# One server, nothing else on it

You need a small Ubuntu server (2 GB of memory), a domain pointing at it, ports 80
and 443 open, and an SMTP login for the sign-in emails.

```bash
git clone https://github.com/peter-peng-w/open-artifact
cd open-artifact/deploy/standalone && sudo ./install.sh
```

| To | Run, in this folder |
| --- | --- |
| Update | `sudo docker compose pull && sudo docker compose up -d` |
| Change a setting | edit `.env`, then `sudo docker compose up -d` |
| See what is happening | `sudo docker compose logs --tail 100 -f` |

Everything people publish is in one database. A copy lands in `backups/` every
night and is kept for two weeks. They are on the same disk as the original, so
turn on your host's own snapshots too.
