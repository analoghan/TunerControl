# TunerControl Server

Optional backend that serves the TunerControl web app and stores the M1 Config Viewer's tune history, the
Harness Builder's harnesses (every saved revision, plus connector images) and the tuning history (saved VE, transient, knock and
fuel pressure analysis runs) in a SQLite database, so every browser sees the same data and it can be queried with SQL.

- No npm dependencies — Node's built-in HTTP server and `node:sqlite`.
- Uploaded `.m1pkg` files are parsed on the server (`lib/m1pkg-parser.js`) and the original file is kept, so
  stored tunes are re-parsed automatically when the parser improves.
- When the M1 Config Viewer or Harness Builder is opened from this server it uses the server; opened any
  other way (GitHub Pages, a local file) it falls back to browser storage as before.

**Requires Node.js 22.13 or newer** (Node 24 LTS recommended). Check with `node --version`.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `8080` | Listen port |
| `HOST` | `127.0.0.1` | Listen address. Keep the default behind a reverse proxy; `0.0.0.0` accepts LAN connections directly |
| `TUNERCONTROL_DB` | `<repo>/data/tunercontrol.db` | SQLite database file |
| `TUNERCONTROL_TOKEN` | *(unset)* | When set, every API call needs it. The page asks for it once per browser |
| `TUNERCONTROL_TLS_CERT`, `TUNERCONTROL_TLS_KEY` | *(unset)* | PEM certificate and key: the server speaks HTTPS itself (see [HTTPS on a LAN-only host](#https-on-a-lan-only-host)) |

Set `TUNERCONTROL_TOKEN` to a long random value (`openssl rand -hex 24`) whenever anything other than
the server itself can reach the port. Without it, anyone who can reach the server can read and change
tune data.

## Option A — systemd

```bash
# Node 24 (example for Debian/Ubuntu; any Node >= 22.13 works)
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt-get install -y nodejs

# App + service user
sudo git clone https://github.com/analoghan/TunerControl.git /opt/tunercontrol
sudo useradd --system --home /var/lib/tunercontrol --shell /usr/sbin/nologin tunercontrol

# Token (and any overrides such as HOST/PORT)
echo "TUNERCONTROL_TOKEN=$(openssl rand -hex 24)" | sudo tee /etc/tunercontrol.env
sudo chmod 600 /etc/tunercontrol.env

sudo cp /opt/tunercontrol/deploy/tunercontrol.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now tunercontrol
journalctl -u tunercontrol -f
```

The database is created at `/var/lib/tunercontrol/tunercontrol.db`. The unit listens on `127.0.0.1:8080`;
put a reverse proxy in front for HTTPS (below) or add `HOST=0.0.0.0` to `/etc/tunercontrol.env` for plain
HTTP on a trusted LAN.

Update: `cd /opt/tunercontrol && sudo git pull && sudo systemctl restart tunercontrol`.

## Option B — Docker

```bash
git clone https://github.com/analoghan/TunerControl.git && cd TunerControl
docker build -t tunercontrol .
docker run -d --name tunercontrol --restart unless-stopped \
  -p 127.0.0.1:8080:8080 -v tunercontrol-data:/data \
  -e TUNERCONTROL_TOKEN=$(openssl rand -hex 24) tunercontrol
docker logs tunercontrol          # shows the listening address
```

Drop the `127.0.0.1:` prefix on `-p` to expose the port on the LAN instead of only to a local proxy.
Update by pulling, rebuilding and re-creating the container; the `tunercontrol-data` volume keeps the database.

## HTTPS with a reverse proxy

Keep the server on `127.0.0.1:8080` (with Docker, publish `-p 127.0.0.1:8080:8080`) and let the proxy
handle the public side. A single tune upload is limited to 64 MB, but a backup restored on the **Backup & Restore** page can be up
to 512 MB, so the proxy's request size limit must allow that. The server already compresses its responses,
so the proxy doesn't need to.

### nginx

`/etc/nginx/sites-available/tunercontrol`:

```nginx
server {
    listen 80;
    server_name tune.example.com;

    # nginx allows only 1 MB per request by default; uploads and restores need more
    client_max_body_size 512m;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # Stream uploads straight to Node, and allow time for big restores
        proxy_request_buffering off;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
    }
}
```

```bash
sudo ln -s /etc/nginx/sites-available/tunercontrol /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx

# HTTPS: certbot adds the 443 server block, the HTTP->HTTPS redirect and renewal
sudo apt-get install -y certbot python3-certbot-nginx
sudo certbot --nginx -d tune.example.com
```

To serve it under a path instead of its own hostname, use `location /tuner/ { proxy_pass
http://127.0.0.1:8080/; ... }` (trailing slash on both) and open `https://example.com/tuner/m1-config/`.
The page finds the API relative to its own URL, so nothing else needs changing.

### Caddy

Caddy obtains certificates automatically and has no request size limit by default.
`/etc/caddy/Caddyfile`:

```
tune.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

Either way, open `https://tune.example.com/m1-config/`; the note under the import button should say tunes
are stored on the server. Keep `TUNERCONTROL_TOKEN` set even behind HTTPS.

## HTTPS on a LAN-only host

Browsers allow USB (Web Serial) and Bluetooth only on `https://` pages or `localhost`, so the **CANisolator Config Tool** can talk to
the board from another computer only when TunerControl is served over HTTPS. A LAN name such as `tuner.home.local` can't get a
public certificate; use your own small certificate authority (CA) instead, and make every computer that opens the site trust it.
A self-signed certificate whose warning you click through is not enough: the page shows as "Not secure" and USB may stay blocked.

**mkcert** (simplest; built-in HTTPS, no proxy):

```bash
# On your Mac (brew install mkcert): create a CA, trust it here, and make a certificate for the server's name(s)
mkcert -install
mkcert tuner.home.local 192.168.1.20          # → tuner.home.local+1.pem and tuner.home.local+1-key.pem

# Copy both files to the server, then point TunerControl at them (systemd: in the EnvironmentFile; Docker: mount and -e)
TUNERCONTROL_TLS_CERT=/etc/tunercontrol/cert.pem
TUNERCONTROL_TLS_KEY=/etc/tunercontrol/key.pem
```

Restart the server; it logs `listening on https://…`. Open `https://tuner.home.local:8080/`. Every *other* computer that opens
the site must trust the same CA: copy `rootCA.pem` from `mkcert -CAROOT` and add it as a trusted root (macOS: Keychain Access → System →
import, then "Always Trust"; Windows: `certutil -addstore Root rootCA.pem`). Keep `rootCA-key.pem` private; it never leaves your Mac.
The certificate lasts about two years; run `mkcert` again and replace the files before then.

**Caddy** (if a proxy already runs there): `tls internal` makes Caddy its own CA. Trust Caddy's root
(`/var/lib/caddy/.local/share/caddy/pki/authorities/local/root.crt`) on each computer as above.

```
tuner.home.local {
    tls internal
    reverse_proxy 127.0.0.1:8080
}
```

## Moving everything from browser storage

1. Open the **Backup & Restore** page (`/backup/`) the way you used the tools before (it reads browser storage) and
   click **Download backup**.
2. Open the same page from the server, choose that file and click **Restore**.

Tunes (with their original `.m1pkg` files), resource names and labels, the tuning history, harnesses with every
revision, harness systems with their CAN networks and harness pictures all come across, with the same ids, so systems
still point at their harnesses.

## Backups

The database is one file. A consistent copy while the server runs:

```bash
sqlite3 /var/lib/tunercontrol/tunercontrol.db ".backup '/backups/tunercontrol-$(date +%F).db'"
```

`GET /api/backup` returns the same full JSON backup the **Backup & Restore** page downloads — tunes with their original
files, resource names and labels, tuning history runs, harnesses with every revision, systems and CAN networks, and
harness pictures — and `POST /api/backup` restores one into an empty or existing database (anything already stored with
the same id is kept). That file also restores into browser storage, so it is the way to recover if the server is lost.

## Querying the data

`cell_values` holds one row per value per tune — scalars (`cell_key` = `''`), axis sites (`X[i]`, `Y[i]`)
and table cells (`V[x,y]`). Values are in the units the package stores (deg/s, Pa, s, ratio…); the
viewer converts them to M1 Tune's display units.

```sql
-- How one fuel timing cell changed across every tune
SELECT tune_name, modified, value FROM cell_values
WHERE item_name = 'Fuel.Timing.Primary.Main' AND cell_key = 'V[4,3]' ORDER BY modified;

-- Every ignition item that differs between two tunes
SELECT a.item_name, a.cell_key, a.value AS before, b.value AS after
FROM cell_values a JOIN cell_values b USING (item_name, cell_key)
WHERE a.tune_name LIKE '%V54' AND b.tune_name LIKE '%V55'
  AND a.item_name LIKE 'Ignition.%' AND a.value IS NOT b.value;
```

The same history is available over HTTP: `GET /api/history?item=Fuel.Timing.Primary.Main&cell=V[4,3]`.

Saved analysis runs are in `runs` (one row per run; `summary_json` holds the key results, `data_json` the settings and detail):

```sql
-- Rail pressure tracking and knock events, run by run
SELECT tool, log_time, tune_name, json_extract(summary_json, '$.pctWithin') AS within_pct,
       json_extract(summary_json, '$.events') AS knock_events
FROM runs WHERE tool IN ('fuel-pressure', 'knock') ORDER BY log_time;
```

Over HTTP: `GET /api/runs?tool=ve&full=1`, `POST /api/runs`, `PUT /api/runs/<id>` (note), `DELETE /api/runs/<id>`.
See the header of `server.js` for the full API.
