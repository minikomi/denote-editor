#!/bin/bash
# Republish denote articles
set -e

cd /home/exedev/denote-web

# Build if needed
if [ ! -f publish-notes ] || [ cmd/publish/main.go -nt publish-notes ]; then
    make publish
fi

# Regenerate site
./publish-notes -out /home/exedev/published

echo "Done. Site available at https://denote.exe.xyz:6767/"
