import type { Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import type { DatabaseSync } from 'node:sqlite';
import { hashOpaqueToken, verifyJwt, type UserRole } from './auth';

interface ConnectedClient {
  ws: WebSocket;
  kind: 'user' | 'device';
  orgId: string;
  userId?: string;
  userName?: string;
  role?: UserRole;
  deviceId?: string;
  hostname?: string;
}

export class RealtimeHub {
  private wss: WebSocketServer;
  private clients = new Set<ConnectedClient>();
  // Item #25: Technician collision detection & live ticket presence
  private ticketViewers = new Map<
    string,
    Map<string, { userId: string; userName: string; role: string; orgId: string; since: string }>
  >();

  constructor(server: HttpServer, private db: DatabaseSync) {
    this.wss = new WebSocketServer({ server, path: '/ws' });
    this.wss.on('connection', (ws, req) => this.handleConnection(ws, req.url || ''));
  }

  private handleConnection(ws: WebSocket, rawUrl: string) {
    const parsed = new URL(rawUrl, 'http://localhost');
    const token = parsed.searchParams.get('token');
    const deviceToken = parsed.searchParams.get('deviceToken');

    let client: ConnectedClient | null = null;

    if (token) {
      const payload = verifyJwt(token);
      if (payload) {
        client = {
          ws,
          kind: 'user',
          orgId: payload.orgId,
          userId: payload.sub,
          userName: payload.name,
          role: payload.role,
        };
      }
    } else if (deviceToken) {
      const hash = hashOpaqueToken(deviceToken);
      const row = this.db
        .prepare('SELECT id, organization_id, hostname FROM devices WHERE device_token_hash = ?')
        .get(hash) as { id: string; organization_id: string; hostname: string } | undefined;
      if (row) {
        client = {
          ws,
          kind: 'device',
          orgId: row.organization_id,
          deviceId: row.id,
          hostname: row.hostname,
        };
      }
    }

    if (!client) {
      ws.close(4001, 'Unauthorized');
      return;
    }

    const activeClient = client;
    this.clients.add(activeClient);
    this.send(ws, 'connected', {
      kind: activeClient.kind,
      orgId: activeClient.orgId,
      userId: activeClient.userId,
      deviceId: activeClient.deviceId,
    });

    ws.on('message', (raw) => this.handleMessage(activeClient, String(raw)));
    ws.on('close', () => {
      this.clients.delete(activeClient);
      if (activeClient.userId) {
        this.clearUserPresence(activeClient.orgId, activeClient.userId);
      }
    });
  }

  private clearUserPresence(orgId: string, userId: string) {
    for (const [ticketId, viewers] of this.ticketViewers.entries()) {
      if (viewers.delete(userId)) {
        this.broadcastToOrg(
          orgId,
          'presence:ticket_viewers',
          { ticketId, viewers: Array.from(viewers.values()) },
          ['technician', 'org_admin']
        );
        if (viewers.size === 0) this.ticketViewers.delete(ticketId);
      }
    }
  }

  private send(ws: WebSocket, event: string, payload: unknown) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ event, payload }));
    }
  }

  private handleMessage(sender: ConnectedClient, raw: string) {
    try {
      const msg = JSON.parse(raw) as { event?: string; payload?: any };
      if (!msg.event) return;

      // Remote support signaling (strictly scoped to sender.orgId)
      if (msg.event === 'remote:request') {
        if (sender.kind !== 'user' || sender.role === 'end_user') return;
        const { targetDeviceId, targetUserId, sessionId, ticketId } = msg.payload || {};
        const requestPayload = {
          sessionId,
          ticketId,
          fromUserId: sender.userId,
          technicianName: sender.userName || 'IT Support',
        };
        if (targetDeviceId) {
          this.sendToDevice(sender.orgId, targetDeviceId, 'remote:request', requestPayload);
        }
        if (targetUserId) {
          this.sendToUser(sender.orgId, targetUserId, 'remote:request', requestPayload);
        }
        if (!targetDeviceId && !targetUserId) {
          this.broadcastToOrg(sender.orgId, 'remote:request', requestPayload);
        }
        return;
      }

      if (msg.event === 'remote:consent') {
        const { toUserId, sessionId, accepted, ticketId } = msg.payload || {};
        const consentPayload = {
          sessionId,
          ticketId,
          accepted: Boolean(accepted),
          fromDeviceId: sender.deviceId,
          fromUserId: sender.userId,
        };
        if (toUserId) {
          this.sendToUser(sender.orgId, toUserId, 'remote:consent', consentPayload);
        } else {
          this.broadcastToOrg(sender.orgId, 'remote:consent', consentPayload, [
            'technician',
            'org_admin',
          ]);
        }
        return;
      }

      if (msg.event === 'remote:signal') {
        const { toUserId, toDeviceId, sessionId, ticketId, signal } = msg.payload || {};
        const relayPayload = {
          sessionId,
          ticketId,
          signal,
          fromUserId: sender.userId,
          fromDeviceId: sender.deviceId,
        };
        if (toDeviceId) {
          this.sendToDevice(sender.orgId, toDeviceId, 'remote:signal', relayPayload);
        } else if (toUserId) {
          this.sendToUser(sender.orgId, toUserId, 'remote:signal', relayPayload);
        } else {
          // Broadcast within the same org (excluding sender) for ticket-room handshake
          for (const client of this.clients) {
            if (client !== sender && client.orgId === sender.orgId) {
              this.send(client.ws, 'remote:signal', relayPayload);
            }
          }
        }
        return;
      }

      if (msg.event === 'remote:end') {
        const { toUserId, toDeviceId, sessionId } = msg.payload || {};
        const endPayload = { sessionId, endedBy: sender.userName || sender.hostname || 'Peer' };
        if (toDeviceId) this.sendToDevice(sender.orgId, toDeviceId, 'remote:end', endPayload);
        if (toUserId) this.sendToUser(sender.orgId, toUserId, 'remote:end', endPayload);
        if (!toDeviceId && !toUserId) {
          for (const client of this.clients) {
            if (client !== sender && client.orgId === sender.orgId) {
              this.send(client.ws, 'remote:end', endPayload);
            }
          }
        }
        return;
      }

      // Unattended background remote access trigger (technician/org_admin only)
      if (msg.event === 'remote:unattended_connect') {
        if (sender.kind !== 'user' || sender.role === 'end_user') return;
        const { targetDeviceId, sessionId } = msg.payload || {};
        if (!targetDeviceId) return;
        const payload = {
          sessionId: sessionId || `UNATT-${Date.now()}`,
          targetDeviceId,
          fromUserId: sender.userId,
          technicianName: sender.userName || 'IT Support',
        };
        this.sendToDevice(sender.orgId, targetDeviceId, 'remote:unattended_connect', payload);
        // Also notify desktop host sessions in the same org listening for unattended connect
        this.broadcastToOrg(sender.orgId, 'remote:unattended_connect', payload);
        return;
      }

      // Live Interactive Remote Terminal (PTY / streaming command relay over WebSocket)
      if (msg.event === 'pty:open' || msg.event === 'pty:input' || msg.event === 'pty:close') {
        if (sender.kind !== 'user' || sender.role === 'end_user') return;
        const { deviceId, sessionId, data } = msg.payload || {};
        if (!deviceId) return;
        this.sendToDevice(sender.orgId, deviceId, msg.event, {
          sessionId,
          deviceId,
          fromUserId: sender.userId,
          technicianName: sender.userName || 'IT Support',
          data,
        });
        return;
      }

      if (msg.event === 'pty:output') {
        const { toUserId, sessionId, deviceId, data, exitCode } = msg.payload || {};
        const outPayload = {
          sessionId,
          deviceId: deviceId || sender.deviceId,
          data,
          exitCode,
        };
        if (toUserId) {
          this.sendToUser(sender.orgId, toUserId, 'pty:output', outPayload);
        } else {
          this.broadcastToOrg(sender.orgId, 'pty:output', outPayload, ['technician', 'org_admin']);
        }
        return;
      }

      // Item #25: Live Technician Presence / Collision Detection
      if (
        (msg.event === 'presence:ticket_enter' || msg.event === 'presence:ticket_leave') &&
        sender.kind === 'user' &&
        sender.userId &&
        sender.role !== 'end_user'
      ) {
        const ticketId = String(msg.payload?.ticketId || '');
        if (!ticketId) return;
        let viewers = this.ticketViewers.get(ticketId);
        if (!viewers) {
          viewers = new Map();
          this.ticketViewers.set(ticketId, viewers);
        }
        if (msg.event === 'presence:ticket_enter') {
          viewers.set(sender.userId, {
            userId: sender.userId,
            userName: sender.userName || 'IT Engineer',
            role: sender.role || 'technician',
            orgId: sender.orgId,
            since: new Date().toISOString(),
          });
        } else {
          viewers.delete(sender.userId);
        }
        this.broadcastToOrg(
          sender.orgId,
          'presence:ticket_viewers',
          { ticketId, viewers: Array.from(viewers.values()) },
          ['technician', 'org_admin']
        );
      }
    } catch {
      // Ignore malformed client frames
    }
  }

  broadcastToOrg(orgId: string, event: string, payload: unknown, onlyRoles?: UserRole[]) {
    for (const client of this.clients) {
      if (client.orgId !== orgId) continue;
      if (onlyRoles && (client.kind !== 'user' || !client.role || !onlyRoles.includes(client.role))) {
        continue;
      }
      this.send(client.ws, event, payload);
    }
  }

  sendToUser(orgId: string, userId: string, event: string, payload: unknown) {
    for (const client of this.clients) {
      if (client.orgId === orgId && client.kind === 'user' && client.userId === userId) {
        this.send(client.ws, event, payload);
      }
    }
  }

  sendToDevice(orgId: string, deviceId: string, event: string, payload: unknown) {
    for (const client of this.clients) {
      if (client.orgId === orgId && client.kind === 'device' && client.deviceId === deviceId) {
        this.send(client.ws, event, payload);
      }
    }
  }

  isDeviceConnected(deviceId: string): boolean {
    for (const client of this.clients) {
      if (client.kind === 'device' && client.deviceId === deviceId && client.ws.readyState === WebSocket.OPEN) {
        return true;
      }
    }
    return false;
  }

  close() {
    this.wss.close();
  }
}
