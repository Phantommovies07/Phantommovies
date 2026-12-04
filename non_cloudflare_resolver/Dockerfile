FROM node:20-alpine
WORKDIR /app
COPY cloudflare_worker ./cloudflare_worker
COPY non_cloudflare_resolver ./non_cloudflare_resolver
ENV PORT=8787
EXPOSE 8787
CMD ["node", "non_cloudflare_resolver/server.mjs"]
