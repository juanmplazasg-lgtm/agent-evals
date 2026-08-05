# The suite ships as a container so it runs the same way on a laptop, in CI and
# on ECS. Multi-stage keeps the toolchain out of the runtime image.

# ---------- build ----------
FROM node:22-bookworm-slim AS build
WORKDIR /app

# Dependencies first, so a source edit does not invalidate the install layer.
COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
# Fail the build on a type error rather than at 3am inside a task.
RUN npx tsc --noEmit

# ---------- runtime ----------
FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

# Production dependencies only. tsx stays because the runner is TypeScript on
# purpose: the cases are read at runtime and the harness is meant to be edited.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
RUN npm i --no-save tsx@4.19.2

# The synthetic dataset is src/data.ts, so it arrives with the source. Only the
# case file lives outside src, because it is the part meant to be edited.
COPY --from=build /app/src ./src
COPY cases ./cases

# Never run as root. The task writes only to /app/reports.
RUN mkdir -p /app/reports && chown -R node:node /app
USER node

# No API key is baked in and none is needed on Bedrock: the ECS task role is
# the credential. On the Anthropic path, ANTHROPIC_API_KEY comes from Secrets
# Manager at run time, never from a build argument.
ENV MODEL_PROVIDER=bedrock \
    AWS_REGION=us-east-1

ENTRYPOINT ["npx", "tsx", "src/runner.ts"]
