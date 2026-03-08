#!/bin/bash
# Publish both sites

cd /home/exedev/denote-web

echo "Publishing poyo.co..."
./publish-notes -out ./published -site poyo.co
rsync -av --delete ./published/ ~/published/

echo "Publishing jitensha.coffee..."
./publish-notes -out ./jitensha-published -site jitensha.coffee
rsync -av --delete ./jitensha-published/ ~/jitensha-published/

echo "Done!"
echo "Access at:"
echo "  poyo.co: https://denote.exe.xyz:8767/"
echo "  jitensha.coffee: https://denote.exe.xyz:8768/"
