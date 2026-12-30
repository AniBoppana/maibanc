#!/bin/sh
# On AWS the database host and login arrive separately; Prisma wants one URL.
set -e
if [ -n "$DB_HOST" ]; then
  export DATABASE_URL="postgresql://$DB_USER:$DB_PASSWORD@$DB_HOST:5432/$DB_NAME?sslmode=require&connection_limit=10"
fi
exec "$@"
