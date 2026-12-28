FROM debian:trixie-slim
ARG TARGETARCH
# Use software emulation. No KVM, host mounts, or privileged container required.
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    python3-guestfs linux-image-cloud-${TARGETARCH} supermin e2fsprogs \
    && rm -rf /var/lib/apt/lists/* \
    && supermin --build /usr/lib/*/guestfs/supermin.d -f ext2 -o /opt/appliance \
    && touch /opt/appliance/README.fixed \
    && chmod -R a+rX /opt/appliance
ENV LIBGUESTFS_PATH=/opt/appliance LIBGUESTFS_BACKEND=direct LIBGUESTFS_BACKEND_SETTINGS=force_tcg \
    LIBGUESTFS_CACHEDIR=/tmp LIBGUESTFS_TMPDIR=/tmp TMPDIR=/tmp HOME=/tmp
COPY recover.py /opt/recover.py
ENTRYPOINT ["/usr/bin/python3", "-B", "/opt/recover.py"]
