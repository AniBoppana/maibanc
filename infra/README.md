# Running Maibanc on AWS

One CloudFormation stack in `us-east-1`: the web app on S3 and CloudFront, the API on ECS Fargate behind a load balancer, and PostgreSQL on RDS. Sign-in stays with Clerk. Expect roughly $50–60 a month at low traffic; the stack emails you if the month is heading over budget.

## First-time setup

1. **Create the stack.**
   ```bash
   aws cloudformation deploy --region us-east-1 --stack-name maibanc \
     --template-file infra/aws.yml --capabilities CAPABILITY_IAM \
     --parameter-overrides AlertEmail=you@example.com
   ```
   It waits for the certificate. In the AWS console, open Certificate Manager and add the validation CNAME records it shows to the domain's DNS. Then confirm the alert email.

2. **Fill in the secrets.** In Secrets Manager, edit `maibanc/app`. `ENCRYPTION_KEY` must be the existing value. `MIGRATION_SOURCE_URL` is the old database's direct (non-pooled) connection string.

3. **Connect GitHub.** `aws cloudformation describe-stacks --region us-east-1 --stack-name maibanc --query 'Stacks[0].Outputs'` lists the values. Under Settings → Secrets and variables → Actions → Variables, set `AWS_DEPLOY_ROLE_ARN`, `API_REPOSITORY`, `WEB_BUCKET`, `WEB_DISTRIBUTION_ID` and `VITE_CLERK_PUBLISHABLE_KEY`. Run the **Deploy to AWS** workflow from `main`; it uploads the first image and the web app.

4. **Copy the database** while the API is still at zero servers. `TaskNetwork` is another stack output.
   ```bash
   aws ecs run-task --region us-east-1 --cluster maibanc --launch-type FARGATE \
     --task-definition maibanc-migration --network-configuration "<TaskNetwork>"
   ```
   The `/maibanc` log group must end with "Migration verified". Then clear `MIGRATION_SOURCE_URL`. Never run this again once the API is live: it replaces the target's contents.

5. **Start the API** by running step 1 again with `ApiDesiredCount=1` added.

6. **Switch DNS.** Point `api` (CNAME) at `ApiDnsTarget`, check `https://api.maibanc.app/health`, then point `www` (CNAME) and the bare domain (ANAME) at `WebDnsTarget`. Leave the `clerk` records alone. Run `scripts/smoke-check.sh`.

7. **Tell Plaid the new address** for banks that are already linked:
   ```bash
   aws ecs run-task --region us-east-1 --cluster maibanc --launch-type FARGATE \
     --task-definition maibanc-daily --network-configuration "<TaskNetwork>" \
     --overrides '{"containerOverrides":[{"name":"daily","command":["node","dist/jobs/updateWebhooks.js"]}]}'
   ```

## Day to day

- **Deploy:** merge to `main`. Tests run first, and a release that fails its health check is rolled back.
- **Logs:** CloudWatch → `/maibanc`.
- **Daily job:** 09:00 UTC, refreshes linked banks and records balances.
- **Backups:** 14 days, restorable to any point. Restoring creates a new database; nothing is overwritten.
- **Changing a secret:** edit it, then restart with `aws ecs update-service --region us-east-1 --cluster maibanc --service maibanc-api --force-new-deployment`.
