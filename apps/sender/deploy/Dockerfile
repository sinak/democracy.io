FROM mcr.microsoft.com/playwright:v1.63.0-noble
WORKDIR /app
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 HOST=0.0.0.0 PORT=8788 SENDER_JOURNAL=/data/journal.jsonl
RUN npm install --omit=dev --no-audit --no-fund playwright@1.63.0 \
    && install -d -m 700 -o pwuser -g pwuser /data
COPY sender.mjs ./dist/sender.mjs
COPY members/ ./members/
USER pwuser
EXPOSE 8788
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:8788/health').then(r => process.exit(r.ok ? 0 : 1))"
CMD ["node", "dist/sender.mjs"]
