FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

COPY . .
RUN npm run build:server && npx vite build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=4000
ENV FIXDESK_DB_PATH=/app/data/fixdesk.sqlite

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/dist-server ./dist-server
COPY --from=builder /app/package.json ./package.json

RUN mkdir -p /app/data
EXPOSE 4000

CMD ["node", "dist-server/index.cjs"]
