# Hardened Docker Deployment for `integrations/push-relay`

Runs `relay.mjs` as a hardened non-root container (`10021:10021`, `read_only: true`, `cap_drop: [ALL]`, `no-new-privileges:true`, `npm`/`npx`/`corepack` stripped from the image) bound strictly to the host's Tailscale IPv4 address on port `8448`, with daily `tailscale cert` renewal via systemd timer.

```bash
# Fresh-host bootstrap (auto-detects Tailscale IPv4 and MagicDNS FQDN):
sudo ./deploy-docker.sh bootstrap

# Routine rebuild & restart:
sudo ./deploy-docker.sh deploy
```

Keep `config.json`, `apns.p8`, `tls.key`, and `state.json` strictly inside `$CONTAINER_DIR/data` (`0700`, owned by `10021:10021`) and never commit them.
