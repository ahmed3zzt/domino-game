FROM oven/bun:1
WORKDIR /app
COPY server.ts ./
COPY src ./src
COPY public ./public
COPY domino-solo.html ./
ENV PORT=3000
EXPOSE 3000
CMD ["bun", "run", "server.ts"]
