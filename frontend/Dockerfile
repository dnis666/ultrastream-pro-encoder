FROM rust:1-bookworm AS wasm
WORKDIR /app
RUN cargo install wasm-pack
COPY wasm ./wasm
RUN wasm-pack build ./wasm --target web --out-dir /app/frontend/lib/wasm-pkg

FROM node:20-bookworm AS deps
WORKDIR /app/frontend
COPY frontend/package.json package.json
RUN npm install

FROM deps AS builder
WORKDIR /app/frontend
COPY frontend .
COPY --from=wasm /app/frontend/lib/wasm-pkg ./lib/wasm-pkg
RUN npm run build

FROM node:20-bookworm AS runner
WORKDIR /app/frontend
ENV NODE_ENV=production
COPY --from=builder /app/frontend/.next ./.next
COPY --from=builder /app/frontend/public ./public
COPY --from=builder /app/frontend/package.json ./package.json
COPY --from=builder /app/frontend/node_modules ./node_modules
EXPOSE 3000
CMD ["npm", "run", "start"]
