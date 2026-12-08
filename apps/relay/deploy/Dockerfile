# The relay is a single bundled file with no dependencies (npm run build -w apps/relay).
# push.sh copies dist/relay.mjs next to this Dockerfile before building on the droplet.
FROM node:22-alpine
WORKDIR /app
COPY relay.mjs ./relay.mjs
USER node
ENV HOST=0.0.0.0 PORT=8787
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:8787/health || exit 1
CMD ["node", "relay.mjs"]
