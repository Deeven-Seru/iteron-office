# syntax=docker/dockerfile:1.7
#
# Build a branded Collabora Online image from MPL-2.0 source.
#
# We deliberately do NOT use the official `collabora/code` image or the
# `code-brand` package: both carry proprietary branding/terms. This recipe
# builds the unbranded source tree and applies our Apache-2.0 overlay.
#
# Build context is the repo root:
#   docker build -f build/Dockerfile -t registry.example.com/office:dev .

ARG SOURCE_REPO=https://github.com/CollaboraOnline/online.mirror.git
ARG SOURCE_REF=main
ARG ENGINE_ASSETS=https://github.com/CollaboraOnline/online/releases/download/for-code-assets/engine-main-assets.tar.gz
ARG ENGINE_ASSETS_SHA256=
ARG BRAND_CONFIG=brand.config.json

# ---------------------------------------------------------------------------
# Builder
# ---------------------------------------------------------------------------
FROM ubuntu:24.04 AS builder

ARG SOURCE_REPO
ARG SOURCE_REF
ARG ENGINE_ASSETS
ARG ENGINE_ASSETS_SHA256

ENV DEBIAN_FRONTEND=noninteractive \
    LC_ALL=C.UTF-8 \
    COLLABORA_ONLINE_REPO=${SOURCE_REPO} \
    COLLABORA_ONLINE_BRANCH=${SOURCE_REF} \
    ENGINE_ASSETS=${ENGINE_ASSETS} \
    ENGINE_ASSETS_SHA256=${ENGINE_ASSETS_SHA256} \
    ONLINE_EXTRA_BUILD_OPTIONS="--disable-branding" \
    BRAND_OVERLAY=/tmp/brand-overlay \
    BRAND_THEME=CO-theme

RUN --mount=type=cache,target=/var/cache/apt \
    mkdir -p /var/cache/apt/archives/partial && \
    rm -f /var/cache/apt/archives/lock /var/cache/apt/archives/partial/* && \
    apt-get update && \
    apt-get -y install --no-install-recommends \
      ca-certificates curl wget git build-essential libtool pkg-config \
      autoconf automake python3 python3-polib python3-lxml \
      libcap-dev libpam-dev libzstd-dev libpng-dev libcppunit-dev libssl-dev \
      fontconfig cpio tzdata findutils nano openssl openssh-client \
      libxcb-shm0 libxcb-render0 libxrender1 libxext6 \
      gperf nasm xsltproc flex bison uuid-dev ninja-build ccache \
      rsync xz-utils zip unzip && \
    rm -rf /var/lib/apt/lists/*

# Node 20 for the frontend build; Ubuntu 24.04 ships Node 18.
RUN curl -fsSL https://deb.nodesource.com/setup_20.x | bash - && \
    apt-get install -y --no-install-recommends nodejs && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /build

COPY build/build.sh build/start-collabora-online.sh /build/
COPY scripts/render-brand.sh /build/render-brand.sh
COPY branding /branding
COPY brand.config.json /brand.config.json

RUN bash /build/render-brand.sh /branding/overlay /tmp/brand-overlay /brand.config.json

# Compiles coolwsd + the frontend against the pinned engine assets, then applies
# the overlay into instdir/usr/share/coolwsd/browser/dist.
RUN bash /build/build.sh

# ---------------------------------------------------------------------------
# Runtime
# ---------------------------------------------------------------------------
FROM ubuntu:24.04

ENV LC_ALL=C.UTF-8 \
    LC_CTYPE=C.UTF-8

ARG SOURCE_REF

LABEL org.opencontainers.image.title="Branded Online Office" \
      org.opencontainers.image.description="White-labelled Collabora Online built from MPL-2.0 source" \
      org.opencontainers.image.source="https://github.com/__ORG__/online" \
      org.opencontainers.image.revision="${SOURCE_REF}" \
      org.opencontainers.image.licenses="MPL-2.0"

RUN --mount=type=cache,target=/var/cache/apt \
    apt-get update && \
    apt-get -y install --no-install-recommends \
      libpng16-16 fontconfig adduser cpio tzdata findutils nano \
      libcap2-bin openssl openssh-client curl \
      libxcb-shm0 libxcb-render0 libxrender1 libxext6 \
      fonts-wqy-zenhei fonts-wqy-microhei fonts-droid-fallback \
      fonts-noto-cjk ca-certificates libnss-wrapper && \
    rm -rf /var/lib/apt/lists/*

COPY --from=builder /build/instdir /
COPY build/start-collabora-online.sh /start-collabora-online.sh

# Same post-install steps as the upstream image: capabilities for the sandbox,
# the cool user, jails, font cache, systemplate.
RUN chmod +x /start-collabora-online.sh && \
    setcap cap_fowner,cap_chown,cap_sys_chroot=ep /usr/bin/coolforkit-caps && \
    setcap cap_sys_admin=ep /usr/bin/coolmount && \
    adduser --quiet --system --group --home /opt/cool cool && \
    rm -rf /opt/cool && \
    mkdir -p /opt/cool/child-roots /opt/cool/cache && \
    chown cool: /opt/cool && \
    chown cool: /opt/cool/child-roots && \
    chown cool: /opt/cool/cache && \
    fc-cache /opt/collaboraoffice/share/fonts/truetype && \
    coolwsd-systemplate-setup /opt/cool/systemplate /opt/collaboraoffice >/dev/null 2>&1 && \
    touch /var/log/coolwsd.log && \
    chown cool:cool /var/log/coolwsd.log && \
    chown -R cool:cool /etc/coolwsd && \
    find /opt/cool -user cool -exec chown -h 1001:1001 {} \;

USER 1001

EXPOSE 9980

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS http://127.0.0.1:9980/hosting/discovery >/dev/null || exit 1

ENTRYPOINT ["/start-collabora-online.sh"]
