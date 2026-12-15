#!/bin/sh
set -eu

APP_DIR=/opt/autodisc
BACKUP_DIR=/opt/autodisc.rollback
SUPPORT_BACKUP=/opt/autodisc-support.rollback
STAGING_DIR=
BUILD_DIR=
UPDATE_DIR=/var/lib/autodisc/updater
UPDATE_REQUEST=$UPDATE_DIR/request
UPDATE_STATUS=$UPDATE_DIR/status
UPDATE_DIAGNOSTICS=$UPDATE_DIR/diagnostics.json
DATABASE_PATH=/var/lib/autodisc/autodisc.sqlite
DATABASE_BACKUP=/opt/autodisc.sqlite.rollback
WAL_BACKUP=/opt/autodisc.sqlite-wal.rollback
SHM_BACKUP=/opt/autodisc.sqlite-shm.rollback
database_snapshot=0
database_existed=0
support_snapshot=0
SERVICE=autodisc.service
current_version=unknown
target_version=unknown
release_found=false
asset_selected=
download_state=not_started
install_state=not_started
verification_state=not_started
last_error=
failure_phase=request_validation

write_status() {
  status_tmp=$(mktemp "$UPDATE_DIR/status.tmp.XXXXXX")
  printf '%s\n' "$1" > "$status_tmp"
  chmod 0644 "$status_tmp"
  mv -f "$status_tmp" "$UPDATE_STATUS"
}

write_diagnostics() {
  node -e '
    const fs = require("node:fs");
    const [path, currentVersion, targetVersion, releaseFound, assetSelected, downloadState, installState, verificationState, lastError] = process.argv.slice(1);
    const temporaryPath = `${path}.${process.pid}.tmp`;
    const report = { currentVersion, targetVersion, releaseFound: releaseFound === "true" ? true : releaseFound === "false" ? false : null, assetSelected: assetSelected || null, downloadState, installState, verificationState, lastError: lastError || null };
    const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0);
    let fd;
    try {
      fd = fs.openSync(temporaryPath, flags, 0o640);
      fs.writeSync(fd, `${JSON.stringify(report)}\n`);
      fs.fsyncSync(fd);
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
    fs.chmodSync(temporaryPath, 0o644);
    fs.renameSync(temporaryPath, path);
  ' "$UPDATE_DIAGNOSTICS" "$current_version" "$target_version" "$release_found" "$asset_selected" "$download_state" "$install_state" "$verification_state" "$last_error"
  chown autodisc:autodisc "$UPDATE_DIAGNOSTICS"
}

log_event() {
  node -e '
    const [event, currentVersion, targetVersion, releaseFound, assetSelected, downloadState, installState, verificationState, error] = process.argv.slice(1);
    console.log(JSON.stringify({ event, currentVersion, targetVersion, releaseFound: releaseFound === "true" ? true : releaseFound === "false" ? false : null, assetSelected: assetSelected || null, downloadState, installState, verificationState, error: error || null }));
  ' "$1" "$current_version" "$target_version" "$release_found" "$asset_selected" "$download_state" "$install_state" "$verification_state" "$last_error"
}

record_event() {
  write_diagnostics
  log_event "$1"
}

rollback() {
  exit_code=$?
  trap - EXIT
  rollback_failed=0
  set +e
  report_rollback_error() {
    printf '%s\n' "AutoDisc updater rollback error: $1" >&2
    rollback_failed=1
  }
  if [ "$exit_code" -ne 0 ]; then
    if [ "$download_state" = in_progress ]; then download_state=failed; fi
    if [ "$install_state" = in_progress ]; then install_state=failed; fi
    last_error="Update failed during $failure_phase (exit code $exit_code); inspect the autodisc-update.service journal"
    write_status failed || report_rollback_error "could not record failure status"
    record_event updateFailed || report_rollback_error "could not record update failure diagnostics"
    if [ -d "$BACKUP_DIR" ]; then
      systemctl stop "$SERVICE" >/dev/null 2>&1 || report_rollback_error "could not stop AutoDisc before restoring files"
      rm -rf "$APP_DIR" || report_rollback_error "could not remove the failed application"
      mv "$BACKUP_DIR" "$APP_DIR" || report_rollback_error "could not restore the previous application"
    fi
    if [ "$database_snapshot" -eq 1 ]; then
      rm -f "$DATABASE_PATH" "${DATABASE_PATH}-wal" "${DATABASE_PATH}-shm" ||
        report_rollback_error "could not remove the failed database"
      if [ "$database_existed" -eq 1 ]; then
        cp -a "$DATABASE_BACKUP" "$DATABASE_PATH" ||
          report_rollback_error "could not restore the database snapshot"
        if [ -f "$WAL_BACKUP" ]; then
          cp -a "$WAL_BACKUP" "${DATABASE_PATH}-wal" ||
            report_rollback_error "could not restore the database WAL snapshot"
        fi
        if [ -f "$SHM_BACKUP" ]; then
          cp -a "$SHM_BACKUP" "${DATABASE_PATH}-shm" ||
            report_rollback_error "could not restore the database shared-memory snapshot"
        fi
      fi
    fi
    if [ "$support_snapshot" -eq 1 ]; then
      cp -a "$SUPPORT_BACKUP/autodisc-update" /usr/local/libexec/autodisc-update ||
        report_rollback_error "could not restore the previous updater helper"
      cp -a "$SUPPORT_BACKUP/autodisc.service" /etc/systemd/system/autodisc.service ||
        report_rollback_error "could not restore the previous AutoDisc service unit"
      cp -a "$SUPPORT_BACKUP/autodisc-update.service" /etc/systemd/system/autodisc-update.service ||
        report_rollback_error "could not restore the previous updater service unit"
      cp -a "$SUPPORT_BACKUP/autodisc-update.path" /etc/systemd/system/autodisc-update.path ||
        report_rollback_error "could not restore the previous updater path unit"
      systemctl daemon-reload || report_rollback_error "systemd could not reload restored units"
      systemctl restart autodisc-update.path >/dev/null 2>&1 ||
        report_rollback_error "the updater path watcher could not be restarted"
    fi
    systemctl restart "$SERVICE" >/dev/null 2>&1 ||
      report_rollback_error "the previous AutoDisc service could not be restarted"
  fi
  if [ -n "$STAGING_DIR" ]; then
    rm -rf "$STAGING_DIR" || report_rollback_error "could not clean the staging directory"
  fi
  if [ -n "$BUILD_DIR" ]; then
    rm -rf "$BUILD_DIR" || report_rollback_error "could not clean the update workspace"
  fi
  if [ "$rollback_failed" -eq 0 ]; then
    rm -rf "$SUPPORT_BACKUP" || report_rollback_error "could not clean the support backup"
    rm -f "$DATABASE_BACKUP" "$WAL_BACKUP" "$SHM_BACKUP" ||
      report_rollback_error "could not clean the database backups"
  else
    printf '%s\n' "AutoDisc rollback was incomplete; recovery files were retained." >&2
  fi
  if [ "$rollback_failed" -ne 0 ]; then exit 1; fi
  exit "$exit_code"
}
trap rollback EXIT

if [ ! -f "$UPDATE_REQUEST" ] || [ -L "$UPDATE_REQUEST" ] || [ ! -O "$UPDATE_REQUEST" ]; then
  echo "No regular AutoDisc update request was found." >&2
  exit 1
fi
REQUEST_MODE=$(stat -c '%a' "$UPDATE_REQUEST")
if [ "$REQUEST_MODE" != "600" ]; then
  echo "AutoDisc update request has unsafe permissions." >&2
  exit 1
fi
version=$(cat "$UPDATE_REQUEST")
rm -f "$UPDATE_REQUEST"
if ! printf '%s\n' "$version" | grep -Eq '^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'; then
  echo "The requested AutoDisc version is invalid." >&2
  exit 1
fi
target_version=$version
current_version=$(node -p 'require("/opt/autodisc/package.json").version')
failure_phase=release_discovery

latest=$(node --input-type=module -e '
  import { readFileSync } from "node:fs";
  const response = await fetch("https://api.github.com/repos/nick709r/DVDTOJELLYFIN/tags?per_page=100", {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "AutoDisc updater" },
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
  const tags = await response.json();
  const versions = tags.map((tag) => tag.name).filter((name) => /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(name));
  if (!versions.length) throw new Error("No stable AutoDisc tags found");
  const compare = (left, right) => {
    const a = left.replace(/^v/, "").split(".").map((part) => BigInt(part));
    const b = right.replace(/^v/, "").split(".").map((part) => BigInt(part));
    for (let index = 0; index < 3; index += 1) {
      if (a[index] !== b[index]) return a[index] > b[index] ? 1 : -1;
    }
    return 0;
  };
  versions.sort((left, right) => {
    return compare(left, right);
  });
  const latest = versions.at(-1);
  const release = tags.find((tag) => tag.name === latest);
  const commitSha = release?.commit?.sha;
  if (!/^[0-9a-f]{40}$/i.test(commitSha || "")) throw new Error("The latest tag has no immutable commit identity");
  const installed = `v${JSON.parse(readFileSync("/opt/autodisc/package.json", "utf8")).version}`;
  if (compare(latest, installed) <= 0) throw new Error("No newer stable AutoDisc version is available");
  console.log(latest);
  console.log(commitSha.toLowerCase());
')
LATEST_VERSION=$(printf '%s\n' "$latest" | sed -n '1p')
LATEST_COMMIT=$(printf '%s\n' "$latest" | sed -n '2p')
if [ "$version" != "$LATEST_VERSION" ] || [ -z "$LATEST_COMMIT" ]; then
  echo "Requested version is no longer the latest stable AutoDisc tag." >&2
  exit 1
fi

release_found=true
asset_selected="https://codeload.github.com/nick709r/DVDTOJELLYFIN/tar.gz/$LATEST_COMMIT"
record_event releaseFound
write_status applying
failure_phase=download
BUILD_DIR=$(mktemp -d -m 0700 /opt/autodisc-update.XXXXXX)
download_state=in_progress
record_event downloadStarted
curl --proto '=https' --tlsv1.2 --fail --silent --show-error --max-time 180 \
  --output "$BUILD_DIR/source.tar.gz" "$asset_selected"
test -s "$BUILD_DIR/source.tar.gz"
tar -tzf "$BUILD_DIR/source.tar.gz" >/dev/null
if tar -tvzf "$BUILD_DIR/source.tar.gz" | grep -E '^[lh]' >/dev/null; then
  echo "The update archive contains symbolic links or hard links." >&2
  exit 1
fi
if tar -tzf "$BUILD_DIR/source.tar.gz" | grep -E '(^/|\.\./|/../)' >/dev/null; then
  echo "The update archive contains unsafe path components." >&2
  exit 1
fi
download_state=completed
record_event downloadCompleted

install_state=in_progress
failure_phase=build_and_install
record_event installStarted
cd "$BUILD_DIR"
tar --no-same-owner --no-same-permissions -xzf source.tar.gz
set -- "$BUILD_DIR"/DVDTOJELLYFIN-*
[ -d "$1" ]
SOURCE_DIR=$1
manifest_version=$(node -p "require(\"$SOURCE_DIR/package.json\").version")
[ "$manifest_version" = "${version#v}" ]
cd "$SOURCE_DIR"
npm ci --include=dev --ignore-scripts --no-audit --no-fund
native_prebuild="node_modules/better-sqlite3/prebuilds/linux-$(node -p process.arch).node"
if [ ! -f "$native_prebuild" ]; then
  npm rebuild better-sqlite3 --no-audit --no-fund
fi
npm run build
npm prune --omit=dev --ignore-scripts --no-audit --no-fund

set -- "$BUILD_DIR"/DVDTOJELLYFIN-*
SOURCE_DIR=$1
failure_phase=file_replacement
STAGING_DIR="/opt/autodisc.next.$$"
install -d -o root -g root -m 0755 "$STAGING_DIR"
for file in package.json package-lock.json tsconfig.json README.md AUTODISC-ARCHITECTURE.md; do
  cp "$SOURCE_DIR/$file" "$STAGING_DIR/"
done
cp -R "$SOURCE_DIR/src" "$SOURCE_DIR/web" "$SOURCE_DIR/dist" "$SOURCE_DIR/node_modules" "$STAGING_DIR/"
chown -R root:root "$STAGING_DIR"

systemctl stop "$SERVICE"
rm -rf "$SUPPORT_BACKUP"
install -d -o root -g root -m 0700 "$SUPPORT_BACKUP"
cp -a /usr/local/libexec/autodisc-update "$SUPPORT_BACKUP/autodisc-update"
cp -a /etc/systemd/system/autodisc.service "$SUPPORT_BACKUP/autodisc.service"
cp -a /etc/systemd/system/autodisc-update.service "$SUPPORT_BACKUP/autodisc-update.service"
cp -a /etc/systemd/system/autodisc-update.path "$SUPPORT_BACKUP/autodisc-update.path"
support_snapshot=1
rm -f "$DATABASE_BACKUP" "$WAL_BACKUP" "$SHM_BACKUP"
if [ -f "$DATABASE_PATH" ]; then
  cp -a "$DATABASE_PATH" "$DATABASE_BACKUP"
  database_existed=1
fi
if [ -f "${DATABASE_PATH}-wal" ]; then cp -a "${DATABASE_PATH}-wal" "$WAL_BACKUP"; fi
if [ -f "${DATABASE_PATH}-shm" ]; then cp -a "${DATABASE_PATH}-shm" "$SHM_BACKUP"; fi
database_snapshot=1
rm -rf "$BACKUP_DIR"
mv "$APP_DIR" "$BACKUP_DIR"
mv "$STAGING_DIR" "$APP_DIR"
STAGING_DIR=
install -o root -g root -m 0755 "$SOURCE_DIR/scripts/autodisc-update.sh" /usr/local/libexec/autodisc-update
install -o root -g root -m 0644 "$SOURCE_DIR/service/autodisc.service" /etc/systemd/system/autodisc.service
install -o root -g root -m 0644 "$SOURCE_DIR/service/autodisc-update.service" /etc/systemd/system/autodisc-update.service
install -o root -g root -m 0644 "$SOURCE_DIR/service/autodisc-update.path" /etc/systemd/system/autodisc-update.path
installed_version=$(node -p 'require("/opt/autodisc/package.json").version')
if [ "$installed_version" != "${version#v}" ] || [ ! -f "$APP_DIR/dist/index.js" ] ||
  ! cmp -s "$SOURCE_DIR/package.json" "$APP_DIR/package.json" ||
  ! cmp -s "$SOURCE_DIR/dist/index.js" "$APP_DIR/dist/index.js"; then
  echo "Installed files do not match the requested AutoDisc release." >&2
  exit 1
fi
install_state=completed
record_event installCompleted

failure_phase=service_restart
record_event restartRequested
systemctl daemon-reload
systemctl restart autodisc-update.path
systemctl start "$SERVICE"

attempt=0
while [ "$attempt" -lt 30 ]; do
  if systemctl is-active --quiet "$SERVICE"; then break; fi
  attempt=$((attempt + 1))
  sleep 2
done
if ! systemctl is-active --quiet "$SERVICE"; then
  echo "The updated AutoDisc service did not become active." >&2
  exit 1
fi

verification_state=pending
record_event restartCompleted
rm -rf "$BUILD_DIR"
BUILD_DIR=
write_status success
trap - EXIT
rm -rf "$BACKUP_DIR"
rm -rf "$SUPPORT_BACKUP"
rm -f "$DATABASE_BACKUP" "$WAL_BACKUP" "$SHM_BACKUP"
