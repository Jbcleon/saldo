#!/usr/bin/env bash
set -euo pipefail
# Distribución oficial, versión y checksum fijados; no latest, sudo ni credenciales AWS en este paso.
[[ "$(uname -s)" == Linux && "$(uname -m)" == x86_64 ]]
installation_dir="${RUNNER_TEMP:?}/saldo-aws-cli"
mkdir -p "$installation_dir"
curl --fail --silent --show-error --proto '=https' --tlsv1.2 \
  'https://awscli.amazonaws.com/awscli-exe-linux-x86_64-2.43.7.zip' \
  --output "$installation_dir/awscli.zip"
printf '%s  %s\n' '392c068dbe744158b8d78b799d45ce2cab314718a59c52ca87f1a023351260c7' "$installation_dir/awscli.zip" | sha256sum --check --status
unzip -q "$installation_dir/awscli.zip" -d "$installation_dir/package"
"$installation_dir/package/aws/install" --install-dir "$installation_dir/install" --bin-dir "$installation_dir/bin"
"$installation_dir/bin/aws" --version | grep -q '^aws-cli/2\.43\.7 '
AWS_PAGER='' "$installation_dir/bin/aws" amplifygen3 help >/dev/null
printf '%s\n' "$installation_dir/bin" >> "${GITHUB_PATH:?}"
