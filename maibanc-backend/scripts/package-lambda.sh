#!/usr/bin/env bash
# Builds api.zip (the app in one file, plus Prisma's Linux engine) and jobs.zip (the same, plus the migration tool).
set -euo pipefail
cd "$(dirname "$0")/.."
out=lambda-build
rm -rf "$out" api.zip jobs.zip
npx prisma generate >/dev/null
# The AWS SDK is already on Lambda; Prisma loads its engine from disk, so it stays a real package.
npx esbuild src/lambda.ts --bundle --platform=node --target=node24 --minify-syntax --keep-names --log-level=warning \
  --external:@aws-sdk/* --external:@prisma/client --outfile="$out/index.js"
mkdir -p "$out/node_modules/@prisma/client/runtime" "$out/node_modules/.prisma/client"
cp node_modules/@prisma/client/{package.json,default.js,index.js} "$out/node_modules/@prisma/client/"
cp node_modules/@prisma/client/runtime/library.js "$out/node_modules/@prisma/client/runtime/"
cp node_modules/.prisma/client/{package.json,default.js,index.js,schema.prisma,libquery_engine-linux-arm64-openssl-3.0.x.so.node} "$out/node_modules/.prisma/client/"
(cd "$out" && zip -qr ../api.zip .)

node -e '
  const { download } = require("@prisma/fetch-engine");
  const { enginesVersion } = require("@prisma/engines-version");
  const dir = require("path").resolve("lambda-build");
  download({ binaries: { "schema-engine": dir }, binaryTargets: ["linux-arm64-openssl-3.0.x"], version: enginesVersion });
'
mv "$out/schema-engine-linux-arm64-openssl-3.0.x" "$out/schema-engine"
chmod 755 "$out/schema-engine"
npx esbuild node_modules/prisma/build/index.js --bundle --platform=node --target=node24 --log-level=error --outfile="$out/migrate/build/index.js"
cp node_modules/prisma/build/prisma_schema_build_bg.wasm "$out/migrate/build/"
cp node_modules/prisma/package.json "$out/migrate/" # it reads its version from here
cp -R prisma "$out/prisma"
(cd "$out" && zip -qr ../jobs.zip .)
du -h api.zip jobs.zip
