#!/usr/bin/env bash
#
# Publish the app image to Docker Hub for self-hosters.
#
#   docker login          # once, interactively — this script never handles credentials
#   ./publish.sh          # build amd64 + arm64, tag :latest + :<git-sha>, push both
#   REF=v1.2.3 ./publish.sh   # publish that release instead of the last commit
#
# This is NOT how the owner's server gets updated — deploy.sh ships a locally built image
# straight to cbs over SSH and never touches a registry. Publishing exists purely so the
# `docker compose pull rohitkaushal7/money:latest` in README.md is true.
#
# One manifest list covers amd64 (x86 servers, Fly) and arm64 (Apple Silicon, 64-bit
# Raspberry Pi OS), so `docker compose pull` resolves the right one with no tag juggling.
# No QEMU/binfmt needed: every RUN in the Dockerfile is pinned to $BUILDPLATFORM and the
# target-arch stage is RUN-free (see the comments there). 32-bit ARM is not shippable —
# DuckDB publishes no 32-bit binding.
#
# buildx pushes straight to the registry rather than building then pushing: a manifest list
# cannot be `--load`ed into the local image store, and publishing is registry-only anyway.
set -euo pipefail
cd "$(dirname "$0")"

IMAGE="${IMAGE:-rohitkaushal7/money}"
PLATFORMS="${PLATFORMS:-linux/amd64,linux/arm64}"
REF="${REF:-HEAD}"

# Tag with the commit so a published image can always be traced back to source. Edits that aren't committed
# wouldn't be in it, so refuse them, as deploy.sh does.
if [ "${REF}" = HEAD ] && ! git diff --quiet HEAD --; then
	echo "ERROR: tracked files have uncommitted changes. Commit them first: only commits are published." >&2
	exit 1
fi
SHA="$(git rev-parse --short "${REF}^{commit}")"
VERSION="$(git describe --tags --always "${SHA}")"

# Build from the committed files and nothing else. This folder also holds statements, notes and tokens that git
# ignores, and an ignore list only keeps out what someone remembered to add to it.
WORK="$(mktemp -d)"
trap 'rm -rf "${WORK:?}"' EXIT
mkdir "${WORK}/src"
git archive --format=tar "${SHA}" | tar -x -C "${WORK}/src"

build() {
	docker buildx build -f "${WORK}/src/apps/server/Dockerfile" --build-arg APP_VERSION="${VERSION}" "$@" "${WORK}/src"
}

# Look inside before anything leaves this machine: whatever is in the image must be a committed file, a dependency
# or the built web app. A push can't be taken back.
echo "==> Building ${VERSION} here to check what is in it"
CHECK="${IMAGE}:check-${SHA}"
build --load -t "${CHECK}"
CONTAINER="$(docker create "${CHECK}" sh)"
docker export "${CONTAINER}" | tar -t >"${WORK}/all"
docker rm "${CONTAINER}" >/dev/null
docker rmi "${CHECK}" >/dev/null
grep '^app/.*[^/]$' "${WORK}/all" | grep -vE '(^|/)node_modules/|^app/apps/web/dist/' | sed 's#^app/##' | sort >"${WORK}/shipped"
git ls-tree -r --name-only -z "${SHA}" | tr '\0' '\n' | sort >"${WORK}/committed"
if [ ! -s "${WORK}/shipped" ]; then
	echo "ERROR: couldn't list what is in the image. Nothing was pushed." >&2
	exit 1
fi
EXTRA="$(comm -23 "${WORK}/shipped" "${WORK}/committed")"
if [ -n "${EXTRA}" ]; then
	echo "ERROR: the image holds files that aren't committed. Nothing was pushed:" >&2
	echo "${EXTRA}" | head -20 >&2
	exit 1
fi
echo "    $(wc -l <"${WORK}/shipped") files, all committed"

echo "==> Pushing ${IMAGE}:${SHA} and :latest for ${PLATFORMS}"
if ! build --platform "${PLATFORMS}" -t "${IMAGE}:${SHA}" -t "${IMAGE}:latest" --push; then
	echo
	echo "❌ build/push failed. If this is an auth error, run:  docker login" >&2
	echo "   (log in yourself — this script deliberately never handles credentials.)" >&2
	exit 1
fi

# Confirm the manifest list really carries every platform — a single-arch push would still
# look like a success above, and self-hosters on the missing arch are the ones who'd find out.
echo "==> Published platforms:"
docker buildx imagetools inspect "${IMAGE}:${SHA}" | grep -i platform

echo "==> Done. Self-hosters get it with:"
echo "      docker compose pull && docker compose up -d"
echo "    Pinned:  ${IMAGE}:${SHA}"
