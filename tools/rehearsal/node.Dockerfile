# Rehearsal runtime matching the production server: Ubuntu 26.04, Node 24.18.0, npm 11.16.0, PM2.
FROM ubuntu:26.04
ARG NODE_VERSION=24.18.0
RUN apt-get update -qq \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends curl xz-utils ca-certificates util-linux \
 && rm -rf /var/lib/apt/lists/*
RUN cd /tmp \
 && curl -fsSLO https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz \
 && curl -fsSL https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt | grep " node-v${NODE_VERSION}-linux-x64.tar.xz$" | sha256sum -c - \
 && tar -xJf node-v${NODE_VERSION}-linux-x64.tar.xz -C /opt && rm node-v${NODE_VERSION}-linux-x64.tar.xz
ENV PATH=/opt/node-v${NODE_VERSION}-linux-x64/bin:$PATH
RUN npm install -g npm@11.16.0 pm2@7 >/dev/null 2>&1 && node -v && npm -v && pm2 -v
# Service account, like the production PM2 user; never root.
RUN useradd -m -s /bin/bash cosmetic \
 && install -d -o cosmetic -g cosmetic -m 750 /srv/release /var/lib/cosmetic /var/lib/cosmetic/uploads \
 && install -d -o cosmetic -g cosmetic -m 700 /var/lib/cosmetic/uploads.sku-private /etc/cosmetic
CMD ["sleep", "infinity"]
