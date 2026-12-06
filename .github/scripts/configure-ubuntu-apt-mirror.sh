#!/usr/bin/env bash
# Add a last-resort runner apt mirror without changing official preference, suites, or archive trust.
set -euo pipefail

# An alternate apt directory lets fixture tests exercise the same validation without sudo.
apt_dir="${1:-/etc/apt}"
sources="$apt_dir/sources.list.d/ubuntu.sources"
mirrors="$apt_dir/apt-mirrors.txt"

fail() {
  echo "Ubuntu apt mirror bootstrap: $*" >&2
  exit 1
}

[[ $# -le 1 ]] || fail "expected at most one apt directory"
[[ "$(uname -s)" == Linux && "$(uname -m)" == x86_64 ]] || fail "expected a Linux x64 runner"
[[ -f "$sources" && -f "$mirrors" && -d "$apt_dir/apt.conf.d" ]] || fail "missing runner apt configuration"

# Check each deb822 stanza, not just matching lines. Reject folded URI/key fields rather than
# overlooking additional values on continuation lines. Leave the original source file unchanged.
awk '
  BEGIN { RS = ""; FS = "\n" }
  {
    uris = keys = fields = 0; field = ""
    for (i = 1; i <= NF; i++) {
      line = $i
      if (line ~ /^#/) continue
      if (line ~ /^[ \t]/) {
        if (field == "uris" || field == "signed-by" || field == "trusted" ||
            field == "check-valid-until" || field == "check-date" ||
            field ~ /^allow-(insecure|weak|downgrade-to-insecure)$/) invalid = 1
        continue
      }
      colon = index(line, ":")
      if (!colon) { invalid = 1; continue }
      field = tolower(substr(line, 1, colon - 1))
      value = substr(line, colon + 1)
      gsub(/^[ \t]+|[ \t\r]+$/, "", value)
      fields++
      if (field == "uris") {
        uris++
        if (value != "mirror+file:/etc/apt/apt-mirrors.txt") invalid = 1
      }
      if (field == "signed-by") {
        keys++
        if (value != "/usr/share/keyrings/ubuntu-archive-keyring.gpg") invalid = 1
      }
      if ((field == "trusted" || field ~ /^allow-(insecure|weak|downgrade-to-insecure)$/) &&
          tolower(value) != "no") invalid = 1
      if ((field == "check-valid-until" || field == "check-date") && tolower(value) != "yes") invalid = 1
    }
    if (fields) {
      stanzas++
      if (uris != 1 || keys != 1) invalid = 1
    }
  }
  END { exit (!stanzas || invalid) }
' "$sources" || fail "unexpected Ubuntu source URI or archive trust configuration"

# Extend only image mirror lists whose priorities we understand. Other runner lists
# still use the validated Ubuntu source and keyring, but keep their own mirrors.
if fallback_present=$(awk '
  BEGIN {
    FS = "\t"
    archive = "https://archive.ubuntu.com/ubuntu/"
    security = "https://security.ubuntu.com/ubuntu/"
    fallback = "https://mirrors.edge.kernel.org/ubuntu/"
    expected["http://azure.archive.ubuntu.com/ubuntu/"] = "priority:1"
    expected["http://us-east-2.ec2.archive.ubuntu.com/ubuntu/"] = "priority:1"
    expected[archive] = "priority:2"
    expected[security] = "priority:3"
    expected[fallback] = "priority:4"
  }
  /^[ \t]*($|#)/ { next }
  {
    if (NF != 2 || !($1 in expected) || $2 != expected[$1] || seen[$1]++) invalid = 1
    if ($2 == "priority:1") cloud++
  }
  END {
    if (invalid || cloud > 1 || seen[archive] != 1 || seen[security] != 1) exit 1
    print seen[fallback] + 0
  }
' "$mirrors"); then
  # APT tries lower priorities first, per file. Preserve the image entries on repeat calls.
  if [[ "$fallback_present" == 0 ]]; then
    {
      if [[ -n "$(tail -c 1 "$mirrors")" ]]; then printf '\n'; fi
      printf '%s\tpriority:4\n' 'https://mirrors.edge.kernel.org/ubuntu/'
    } >> "$mirrors"
  fi
  printf '%s\n' 'Ubuntu apt mirrors: official priorities retained; kernel.org fallback priority 4'
else
  printf '%s\n' 'Ubuntu apt mirrors: unrecognized runner list; leaving it unchanged' >&2
fi

# Sort after image retry settings. Incomplete index refreshes must fail, not use stale lists.
cat > "$apt_dir/apt.conf.d/zzz-hunk-ci" <<'EOF'
Acquire::Retries "1";
Acquire::http::Timeout "20";
Acquire::https::Timeout "20";
APT::Update::Error-Mode "any";
EOF
