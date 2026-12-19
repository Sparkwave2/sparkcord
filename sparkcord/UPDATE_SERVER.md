# Updating a Sparkcord server to the one-container version

Instructions for the agent (or person) who runs the Sparkcord server. Read all of it
before running anything.

## What is changing and why it isn't a normal update

Until now the server ran Fluxer's *old layout*: about 20 containers from
`docker-compose.yml`, with `api`, `worker` and `app-proxy` swapped for Sparkcord images
(`sparkcord/fluxer-api:dev`, `sparkcord/fluxer-app-proxy:dev`).

Fluxer stopped releasing that layout, security fixes included. This Sparkcord is based on
Fluxer **2026.1213.174433**, where **one container runs everything**, with its own
PostgreSQL. Valkey, SeaweedFS and NATS containers are gone: their data moves into
PostgreSQL and plain files.

So the data has to be **moved once**, with the tools inside the new image. Nothing is
changed in the old containers' volumes, so going back is possible until you delete them.

| | Old | New |
| --- | --- | --- |
| Images | `sparkcord/fluxer-api:dev`, `sparkcord/fluxer-app-proxy:dev`, `sparkcord/tracker:dev` + ~17 from Fluxer | `sparkcord/fluxer:<version>`, `sparkcord/tracker:<version>` |
| Folder | the old one, e.g. `~/fluxer` | a new one, e.g. `~/sparkcord` |
| Settings | `.env` | `fluxer.env` |
| Data | `*_postgres-data`, `*_valkey-data`, `*_seaweedfs-data`... | one volume, `fluxer-data` |

**What was tested:** this exact route (backup, `import`, `restore`, start) was done on the
local test server, which came from the same old layout and Sparkcord version. Every table
had the same number of rows afterwards, and uploads, tuppers, name fonts, soundboard,
personal emojis and Catnip Café saves were all there. The Discord bridge was tried locally
with a real bot: messages and pictures work both ways.
**What was not tested:** this server. Its processor (arm64), its domain and HTTPS, the VPS
in front of it, and its own coturn are all different from the local test. Reactions and
polls over the Discord bridge were only tried against a stand-in for Discord, and
Sparkcord profile pictures on Discord can only be seen from a public server (step 9).

## Rules

- Do not run `docker compose down -v` anywhere, and don't delete the old volumes or folder,
  until the owner has used the new server and says so.
- Do not use `rexctl migrate`: it refuses servers whose compose files replace images, and
  would start Fluxer without Sparkcord.
- Do not mix versions. The image must be built on the Fluxer release named in `UPSTREAM`.
- Don't print `.env`, `fluxer.env`, or anything from `backup/` into chat or logs: they hold
  every password and key.
- Several steps use names set in earlier ones (`OLD`, `NEW`, `project`, `BUNDLE`, `C`,
  `archive`). If your commands each run in a new shell, start every one with
  `. ~/sparkcord-update.sh`, the file step 0 makes and later steps add to.
- If a step's output differs from what's described, stop and ask the owner.
- Tell the owner before step 4: the server is **offline from step 4 to step 8**. Expect
  10 to 30 minutes, mostly copying.

## 0. Look before you touch

Run these and keep the output. The steps below use the names they show.

```sh
OLD=~/fluxer                       # the folder with the old docker-compose.yml and .env
NEW=~/sparkcord                    # the new folder; its name must differ from the old project's
project=$(docker ps -a --format '{{.Label "com.docker.compose.project"}} {{.Image}}' | awk '$2 ~ /fluxer-api/ {print $1; exit}')
echo "project: $project"           # usually fluxer
printf 'OLD=%s\nNEW=%s\nproject=%s\n' "$OLD" "$NEW" "$project" > ~/sparkcord-update.sh
docker compose ls -a               # which -f files the project was started with
docker network ls | grep "$project"
docker ps --format '{{.Names}}\t{{.Image}}\t{{.Ports}}' | sort
uname -m; free -h; df -h /var/lib/docker "$HOME"
docker version --format '{{.Server.Version}}'; docker compose version
```

Check:

- **Docker 24 or newer** with the Compose plugin.
- **Free disk**: about 4 GB for the image, plus three times the size of the uploads and the
  database (`docker system df -v | grep "$project"`).
- **Which address and ports the `edge` container publishes**, and how visitors reach it.
  This server sits behind a VPS that forwards to it, so the new container must listen on
  **the same address and port** the old `edge` did. Write them down.
- **The `FLUXER_EDGE_*`, `FLUXER_PUBLIC_*`, `FLUXER_DOMAIN` and `FLUXER_LIVEKIT_*` lines**
  of `$OLD/.env`, any `.yml` files besides the stock ones, and what's in `$OLD/caddy.d` and
  `$OLD/certs`.
- **The tracker's environment**, which says how peer-to-peer sharing finds the TURN relay.
  This server uses a coturn installed on the VPS, not the `turn` container:

  ```sh
  docker inspect "${project}-tracker-1" --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -E '^(STUN|TURN)_' | sed -E 's/(SECRET=).*/\1(hidden)/'
  ```

## 1. Build the new images

Nothing here affects the running server.

### From a server bundle (quick, recommended)

The owner can give you `sparkcord-server-<version>.tar.gz`, made with
`sparkcord/dev/dev.sh bundle`. It has the API and web app already built and works on any
processor.

```sh
tar -xzf sparkcord-server-*.tar.gz && cd sparkcord-server-*/
./install.sh
BUNDLE=$PWD; echo "BUNDLE=$BUNDLE" >> ~/sparkcord-update.sh
```

### From source (slow; needs about 8 GB of free memory and 20 GB of disk)

```sh
cd ~/sparkcord-src && git status --short
```

If that lists changes you made by hand (such as the `style: null` fix in
`GuildOperationsService.ts`, which is now in the repository), save them with
`git stash` first. Then:

```sh
git fetch origin && git checkout sparkcord && git pull --ff-only
ls fluxer_api/src/api/discord_bridge   # missing: this version isn't on GitHub yet, ask the owner
cat sparkcord/UPSTREAM             # release=2026.1213.174433
docker run --rm -u $(id -u):$(id -g) -e HOME=/tmp -v "$PWD":/src -w /src node:26-trixie-slim sh -c '
  npx -y pnpm@11.27.0 install --frozen-lockfile --filter "fluxer_api..." &&
  npx -y pnpm@11.27.0 --filter fluxer_api run build &&
  node sparkcord/dev/emulatorjs.mjs && node sparkcord/dev/ruffle.mjs'
docker build -f fluxer_app_proxy/Dockerfile --target app-dist \
  --build-arg BUILD_VERSION="sparkcord-$(git rev-parse --short HEAD)-$(date +%s)" -t sparkcord/app-assets:dev .
V=$(git rev-parse --short HEAD); R=$(sed -n 's/^release=//p' sparkcord/UPSTREAM)
docker build -f sparkcord/dev/Dockerfile --build-arg BASE_IMAGE=ghcr.io/fluxerapp/fluxer:$R \
  --build-arg SPARKCORD_VERSION=$V --build-context assets=docker-image://sparkcord/app-assets:dev \
  --build-context api=fluxer_api/dist -t sparkcord/fluxer:$V -t sparkcord/fluxer:current sparkcord/dev/tracker
docker build -t sparkcord/tracker:$V -t sparkcord/tracker:current sparkcord/dev/tracker
BUNDLE=$PWD/sparkcord/dev; echo "BUNDLE=$BUNDLE" >> ~/sparkcord-update.sh
```

### Check the image

```sh
docker run --rm --entrypoint cat sparkcord/fluxer:current /opt/fluxer/current/share/VERSION
```

It prints `2026.1213.174433`.

## 2. Set up the new folder

```sh
mkdir "$NEW" && cd "$NEW"
url=https://github.com/fluxerapp/fluxer/releases/download/fluxer-release%402026.1213.174433
curl -fLO "$url/compose.yaml" && curl -fLO "$url/fluxer.env"
cp "$BUNDLE/compose.server.yaml" compose.override.yaml
cp -r "$BUNDLE/caddy.d" caddy.d
```

Use that exact release's files, not `releases/latest`.

**`fluxer.env`**: set `FLUXER_DOMAIN` to the same value as before, then copy over from
`$OLD/.env` only the settings the owner changed, such as email, `FLUXER_EDGE_TLS`,
`FLUXER_EDGE_TRUSTED_PROXIES`, `FLUXER_PUBLIC_PORT`, `FLUXER_LIVEKIT_NODE_IP`,
`FLUXER_LIVEKIT_USE_EXTERNAL_IP` and `FLUXER_LIVEKIT_TURN_SERVERS`. Leave out the
passwords and keys (the import carries them over), everything about PostgreSQL, Valkey,
NATS, SeaweedFS, Meilisearch, images and memory limits, `COMPOSE_FILE`,
`FLUXER_HTTP_PORT` and `FLUXER_HTTPS_PORT`.

**Ports** in `compose.yaml`: inside the container the edge is always on 80 and 443. Change
only the left side to what the old `edge` published, with the address in front if it had
one, e.g. `"100.x.y.z:443:443"`. If the VPS terminates HTTPS and the old edge got plain
HTTP, use `FLUXER_EDGE_MODE=proxy` in `fluxer.env` and publish the old port to container
port **8080** instead of 80/443. Keep 7881 (TCP) and 7882 (UDP) for voice on the same
numbers as before.

**`caddy.d`**: it now has Sparkcord's two files. Copy the owner's own `.caddy` files from
`$OLD/caddy.d` too, but not the old `sparkcord-*.caddy` ones.

**`.env`** in `$NEW` (compose reads it for the tracker): put the old tracker's
`TURN_SECRET` in `SPARKCORD_TURN_SECRET` and `TURN_HOST` (if it had one) in
`SPARKCORD_TURN_HOST`, and its `TURN_SERVERS`, `TURN_PORT` and STUN values in the variables that `compose.override.yaml` names. If the old tracker had any
other `TURN_*` variable, add it under `tracker.environment` in `compose.override.yaml`.
Leave the coturn on the VPS alone; it doesn't change.

```sh
chmod 600 .env fluxer.env
docker compose config --quiet && docker compose run --rm --no-deps fluxer check-config
```

The last line starts with `configuration is valid`.

## 3. Try counting the data

Step 4 counts again for the comparison, once nobody can post anymore.

```sh
Q="select table_name||'='||count(*) from fluxer_kv group by table_name order by 1"
docker exec "${project}-postgres-1" psql -U fluxer -At -c "$Q" > ~/before.txt
wc -l ~/before.txt; grep -E '^(users|guilds|messages|tuppers)=' ~/before.txt
```

## 4. Stop the old server and back it up (offline from here)

```sh
cd "$OLD"
mkdir -p backup && chmod 700 backup
docker stop $(docker ps -q --filter "label=com.docker.compose.project=$project")
docker inspect -f '{{$s := index .Config.Labels "com.docker.compose.service"}}{{range .Mounts}}{{$s}} {{.Type}} {{.Destination}} {{if .Name}}{{.Name}}{{else}}{{.Source}}{{end}}{{println}}{{end}}' $(docker ps -aq --filter "label=com.docker.compose.project=$project") | sort -u > backup/mounts.txt
while read -r service type path source; do
  case $type in
    volume) case $source in "${project}_"*) file=$source ;; *) file=$service$(echo "$path" | tr / -) ;; esac ;;
    bind) file=$service$(echo "$path" | tr / -) ;;
    *) continue ;;
  esac
  docker run --rm -v "$source":/src/data:ro -v "$PWD/backup":/backup alpine:3 tar -C /src -czf "/backup/$file.tar.gz" data
done < backup/mounts.txt
cp .env backup/env
docker start "${project}-postgres-1" "${project}-valkey-1" "${project}-nats-1" "${project}-seaweedfs-1"
sleep 15
docker exec "${project}-postgres-1" pg_dump -U fluxer -Fc fluxer > backup/fluxer.dump
Q="select table_name||'='||count(*) from fluxer_kv group by table_name order by 1"
docker exec "${project}-postgres-1" psql -U fluxer -At -c "$Q" > ~/before.txt
ls -lh backup
```

`backup` has a `.tar.gz` per mount and `fluxer.dump`, none of them empty. Only those four
data containers are running now.

## 5. Import and restore

The new container joins the old network for this, through a temporary file:

```sh
cd "$NEW"
cat > import.yaml <<EOF
services:
  fluxer:
    networks: [default, old]
networks:
  old:
    name: ${project}_fluxer
    external: true
EOF
C="docker compose -f compose.yaml -f compose.override.yaml -f import.yaml"
archive=$($C run --rm --no-deps -T fluxer import - < "$OLD/.env")
echo "$archive"
printf 'C="%s"\narchive=%s\n' "$C" "$archive" >> ~/sparkcord-update.sh
```

The network name is the one step 0 showed. The import lists what it copies and ends with
`import: done`; `$archive` is a path ending in `.tar.zst`.

```sh
$C run --rm --no-deps -T fluxer restore "$archive"
rm import.yaml
```

It ends with `restored the backup of <domain>`.

If the import says a setting has no value, or the old project got settings from more than
`.env`, give it the old containers' environment instead:

```sh
docker inspect $(docker ps -aq --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=api") $(docker ps -aq --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=unfurl") > "$OLD/backup/containers.json"
archive=$($C run --rm --no-deps -T fluxer import - < "$OLD/backup/containers.json")
echo "archive=$archive" >> ~/sparkcord-update.sh
```

## 6. Copy the certificates

Skip this if the old edge served plain HTTP.

```sh
edge=$(awk '($1 == "edge" || $1 == "caddy") && $3 == "/data"' "$OLD/backup/mounts.txt" | cut -d ' ' -f 4-)
docker run --rm -v "$edge":/old:ro -v fluxer-data:/new alpine:3 sh -c '
  mkdir -p /new/edge/caddy
  for d in pki certificates acme; do
    if [ -d "/old/caddy/$d" ]; then rm -rf "/new/edge/caddy/$d" && cp -a "/old/caddy/$d" /new/edge/caddy/; fi
  done
  chown -R 65532:65532 /new/edge && chmod 0700 /new/edge /new/edge/caddy'
```

## 7. Start it

```sh
docker stop $(docker ps -q --filter "label=com.docker.compose.project=$project")
docker update --restart=no $(docker ps -aq --filter "label=com.docker.compose.project=$project")
cd "$NEW" && docker compose up -d --wait
docker compose exec fluxer fluxerd ps
```

The second line keeps the old containers from coming back after a reboot and taking the
ports. `fluxerd ps` shows every service `healthy` within a minute or two. If one isn't:
`docker compose exec fluxer fluxerd logs <service>`.

## 8. Check it

```sh
Q="select table_name||'='||count(*) from fluxer_kv group by table_name order by 1"
docker compose exec -T fluxer fluxerd psql -- -At -c "$Q" > ~/after.txt
diff ~/before.txt ~/after.txt
D=$(sed -n 's/^FLUXER_DOMAIN=//p' fluxer.env)
curl -s -o /dev/null -w '%{http_code}\n' "https://$D/"
curl -s "https://$D/api/v1/_health"; echo
curl -s "https://$D/tracker-ice" | head -c 300; echo
```

- The `diff` shows only small housekeeping changes: `jobs_*` a little higher, and new
  tables such as `message_reaction_count_state`. `users`, `guilds`, `messages` and
  `tuppers` are the same. Anything missing means: go back (below).
- `200`, `OK`, and JSON with a `turn:` address.

Then in a browser, signed in as a normal user (no new sign-in should be needed):

1. Old messages and pictures load, and a new message and upload work.
2. A tupper message shows the tupper's name and picture.
3. Settings has Tuppers, Soundboard, My emojis & stickers and Catnip Café, and the café
   still has its progress.
4. **Creating a new community works** (it was broken before).
5. A voice call connects, from outside the home network too.
6. In the admin panel, open "Search Index" and choose "Reindex everything": search starts
   empty.

7. On a profile, the owner can set a country and location (Settings, Profile), and the
   flag shows its country's name when hovered over.
8. Stream of Consciousness, the wave button in the list on the left, opens, and two people who
   have it open see each other's messages. It keeps no history on purpose.

Tell the owner what you checked and what you couldn't. The server is back online now.

## 9. Switch on the new things (optional, the owner decides)

Nothing here needs a restart or a setting in `fluxer.env`.

### Polls

Fluxer ships with polls off. Off means nobody can make one, and polls from Discord arrive
as plain text. An admin turns them on in the admin panel: "Instance Config", section
"Polls", tick "Allow polls", set "Rollout (basis points)" to `10000` (everybody; `100` would
be 1%), and save that section. People see "Create poll" in the + menu after reloading.

### Discord bridge

It runs inside the server and is set up per community in the app, by someone who manages
that community: Community settings, "Discord". **The owner does this, not you**: it needs
the bot's token, which must not go through chat, logs or files. The server keeps it
encrypted.

Before they start, check that the server can reach Discord. This prints `200`:

```sh
curl -s -o /dev/null -w '%{http_code}\n' https://discord.com/api/v10/gateway
```

What the owner should know:

- **Use a new bot, or a new token.** If the same bot is still connected on the local test
  server, messages in a channel linked on both are copied by both.
- In Discord's Developer Portal the bot needs **Message Content Intent**. Server Members
  and Presence Intent are for the list of people on Discord.
- Invite the bot with the link the tab shows. It asks for the permissions it needs,
  "Add Reactions" and "Manage Webhooks" among them.
- If the old separate script (`sparkcord/bridge/bridge.mjs`) runs anywhere for the same
  channels, stop it first, or everything arrives twice.

Then check, in a linked channel:

1. A message and a picture from each side arrive once on the other, without a reload.
2. **The sender's Sparkcord picture shows on Discord.** Discord fetches it from this server,
   so if it doesn't, open the picture's address from outside the home network. A firewall
   or bot filter on the VPS that refuses Discord gives the same result.
3. A reaction made on Discord shows up here, and the other way round.
4. A poll from each side arrives, if polls are on.

How it is meant to work, so don't report these as faults: pictures from Discord stay on
Discord and disappear here if they are deleted there or the bot is removed; on Discord
all reactions from Sparkcord with the same emoji count as one, the bot's; votes made here
can't be sent to Discord; threads aren't copied.

If something doesn't arrive: `docker compose exec fluxer fluxerd logs api | grep bridge`.

## Going back

Until step "Clean up", the old server is untouched. Anything posted on the new one is lost.

```sh
cd "$NEW" && docker compose down
docker update --restart=unless-stopped $(docker ps -aq --filter "label=com.docker.compose.project=$project")
docker start $(docker ps -aq --filter "label=com.docker.compose.project=$project")
docker volume rm fluxer-data       # only once the old server works again
```

## Clean up

Only when the owner says the new server is fine, and not before a few days have passed:

```sh
cd "$OLD" && docker compose -p "$project" down -v
docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -E '^sparkcord/.*:dev$|fluxer'
```

Show the owner that list and remove the old ones by name with `docker image rm`. Keep
`sparkcord/fluxer:*`, `sparkcord/tracker:current` and
`ghcr.io/fluxerapp/fluxer:2026.1213.174433`. Don't use `docker image prune -a`: it
deletes every image on this machine that no container uses, other projects' included.

Keep `$OLD/backup` somewhere safe for longer. It holds every password and key. The import's
archive can go too: `docker compose exec fluxer rm "$archive"`.

## Every update after this one

No data moves anymore, and the Discord bridge reconnects by itself. Build the new images
(step 1), then:

```sh
cd "$NEW"
docker compose exec fluxer fluxerd backup          # before updating
cp "$BUNDLE"/caddy.d/* caddy.d/
docker compose up -d --wait
```

`install.sh` tags the new images `:current`, which `compose.override.yaml` uses. To pin a
version, or go back to the previous one, put `SPARKCORD_VERSION=<version>` in `.env` and
run `docker compose up -d --wait` again. If `UPSTREAM` names a newer Fluxer release than
the one running, take the `compose.yaml` of that release too and carry over the ports: a
database updated by a newer release can't go back without the backup.

Don't let Fluxer's own updater or the admin panel's upgrade command replace the image:
that installs plain Fluxer without Sparkcord.
