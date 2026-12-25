#!/bin/sh
# Checks the container image the way CI systems use it: sh test/image.sh <image>
set -eu
image=$1
dir=$(mktemp -d)
trap 'sudo rm -rf "$dir" 2>/dev/null || rm -rf "$dir"' EXIT
failed=0

# Built here, so secret scanners skip this file.
key="ghp_$(printf 'aB3d%.0s' 1 2 3 4 5 6 7 8 9)"
git init -q "$dir/clean"
echo 'const a = 1' > "$dir/clean/a.js"
git init -q "$dir/leaky"
echo "connect('$key')" > "$dir/leaky/a.js"
chmod -R a+rX "$dir"

# expect <exit code> <text in the output> <name> <docker arguments...>
expect() {
  code=$1; text=$2; name=$3; shift 3
  status=0
  output=$(docker run --rm "$@" 2>&1) || status=$?
  if [ "$status" = "$code" ] && printf '%s' "$output" | grep -qF -- "$text" && ! printf '%s' "$output" | grep -qF -- "$key"; then
    echo "ok - $name"
  else
    echo "not ok - $name (exit $status, expected $code)"
    printf '%s\n' "$output" | sed "s/$key/<key>/g"
    failed=1
  fi
}

expect 0 'no secrets found' 'a clean project passes' -v "$dir/clean:/repo" "$image"
expect 1 'a.js:1  possible GitHub token' 'a key fails, and is not printed' -v "$dir/leaky:/repo" "$image"
expect 1 'a.js:1  possible GitHub token' 'GitLab and Bitbucket: a shell runs the command in their own folder' -v "$dir/leaky:/builds/app" -w /builds/app "$image" sh -c 'ignoreit check'
expect 1 'a.js:1  possible GitHub token' 'Jenkins: another user, with no home folder' -u 1234:1234 -v "$dir/leaky:/repo:ro" "$image"
expect 2 'not inside a Git repository' 'a folder without Git says so' "$image"
sudo chown -R 4321:4321 "$dir/leaky"
expect 1 'a.js:1  possible GitHub token' 'a project that belongs to another user' -v "$dir/leaky:/repo" "$image"

docker image inspect --format 'size: {{.Size}} bytes, {{.Architecture}}' "$image"
exit "$failed"
