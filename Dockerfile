# ignoreit check, for CI systems other than GitHub: docker run --rm -v "$PWD:/repo" ghcr.io/marcdomain/ignoreit:7
FROM --platform=$BUILDPLATFORM node:24-alpine AS packages
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM alpine:3
LABEL org.opencontainers.image.source="https://github.com/marcdomain/ignoreit" \
      org.opencontainers.image.url="https://marcdomain.dev" \
      org.opencontainers.image.description="Fails a build when a secret is about to be committed. Values are never printed." \
      org.opencontainers.image.licenses="MIT"
# CI systems check out the project as one user and run this as another, which Git refuses by default.
RUN apk add --no-cache git nodejs && git config --system --add safe.directory '*'
WORKDIR /app
COPY --from=packages /app/node_modules ./node_modules
COPY package.json ./
COPY bin/ignoreit.js ./bin/
# What bin/ignoreit.js needs. test/image.sh fails if one is missing.
COPY src/git.js src/patterns.js src/secrets.js src/shared.js src/staged.js ./src/
RUN chmod 755 bin/ignoreit.js && ln -s /app/bin/ignoreit.js /usr/local/bin/ignoreit
WORKDIR /repo
# No ENTRYPOINT: GitLab, Bitbucket and others start a shell in the image and run "ignoreit check" in it.
CMD ["ignoreit", "check"]
