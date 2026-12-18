// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  classifySupportDecision,
  runDecisionClassifierBenchmark,
} from '../../server/src/decisionEngine';

describe('4-Way AI Decision Engine & Intent Classifier', () => {
  it('achieves 100% (16/16) accuracy routing messages across KB, Rust Device Playbook, Computer-Use 5.0, and IT Admin Escalation', async () => {
    const report = await runDecisionClassifierBenchmark(null, null);
    const failed = report.results.filter((r) => !r.passed);
    expect(failed).toEqual([]);
    expect(report.totalCases).toBe(16);
    expect(report.passedCases).toBe(16);
    expect(report.accuracyPercent).toBe(100);
  });

  it('enforces hard security/hardware safety guardrails and multi-attempt escalation override', async () => {
    const ransomware = await classifySupportDecision(null, null, {
      message: 'My files are encrypted by ransomware after clicking a phishing link',
      channel: 'skype',
    });
    expect(ransomware.route).toBe('escalate_to_it_admin');
    expect(ransomware.hardSafetyTriggered).toBe(true);

    const repeatedFailure = await classifySupportDecision(null, null, {
      message: 'How do I set up my email signature',
      channel: 'teams',
      previousAttempts: 2,
    });
    expect(repeatedFailure.route).toBe('escalate_to_it_admin');
    expect(repeatedFailure.hardSafetyTriggered).toBe(true);
  });
});
