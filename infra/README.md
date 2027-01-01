# Running Maibanc on AWS

One CloudFormation stack in `us-west-2`: the web app on S3 and CloudFront, the API and a daily job on Lambda, and PostgreSQL on a private RDS `db.t4g.micro`. Sign-in is on Clerk. The database costs about $14 a month; everything else is built to stay within the always-free limits while usage is small.

## First-time setup

1. **Certificate.** In Certificate Manager in **`us-east-1`**, request one for `maibanc.app` and `*.maibanc.app`, and add the record it shows to the domain's DNS. Keep that record: renewals use it.

2. **Settings.** In Systems Manager → Parameter Store (`us-west-2`), add these as Standard, SecureString, each under `/maibanc/`: `DATABASE_PASSWORD` (a new one, letters and digits only), `ENCRYPTION_KEY` (must be the existing value), `CLERK_SECRET_KEY`, `CLERK_PUBLISHABLE_KEY`, `PLAID_CLIENT_ID`, `PLAID_SECRET`, and optionally `ALPHA_VANTAGE_API_KEY`. Insights uses Claude on Amazon Bedrock and needs no key, but a new AWS account may have to ask AWS Support to enable Bedrock.

3. **Create the stack**, then confirm the two alert emails.
   ```bash
   aws cloudformation deploy --region us-west-2 --stack-name maibanc \
     --template-file infra/aws.yml --capabilities CAPABILITY_IAM \
     --parameter-overrides AlertEmail=you@example.com CertificateArn=<arn>
   ```

4. **Switch DNS.** Point `api` (CNAME) at the `ApiDnsTarget` output, then `www` (CNAME) and the bare domain (ANAME) at `WebDnsTarget`. Leave the `clerk` records alone.

5. **Connect GitHub.** Under Settings → Secrets and variables → Actions → Variables, set `AWS_DEPLOY_ROLE_ARN`, `WEB_BUCKET`, `WEB_DISTRIBUTION_ID` (stack outputs) and `VITE_CLERK_PUBLISHABLE_KEY`. Run **Deploy to AWS** from `main`.

6. **Tell Plaid the new address** for banks that are already linked, and check the site:
   ```bash
   aws lambda invoke --region us-west-2 --function-name maibanc-jobs --cli-read-timeout 900 \
     --cli-binary-format raw-in-base64-out --payload '{"job":"updateWebhooks"}' /dev/stdout
   scripts/smoke-check.sh
   ```

7. **Turn on the daily job** by running step 3 again with `DailyJob=ENABLED` added.

## Day to day

- **Deploy:** merge to `main`. Tests run first, then database migrations, then the release.
- **Database:** private, so only the app can reach it. AWS keeps 14 days of backups, restorable to any point as a new database.
- **Logs:** CloudWatch → `/maibanc`.
- **Daily job:** 09:00 UTC. Saves an extra copy of the database to S3, refreshes linked banks and records balances.
- **Changing a setting:** edit it in Parameter Store, then deploy again so running copies pick it up.

## Spending shutoff

Unusually heavy use, or more than $1 a month of costs other than the database, takes the site offline and sends an email. Billing data lags, so a small charge can still get through. The database keeps running, and costing its usual amount. A separate email warns if the whole AWS account is heading past $20 a month. To turn it back on after finding the cause:

```bash
aws lambda put-function-concurrency --region us-west-2 --function-name maibanc-api --reserved-concurrent-executions 20
aws lambda put-function-concurrency --region us-west-2 --function-name maibanc-jobs --reserved-concurrent-executions 1
```

Then enable both distributions in the CloudFront console.

Insights has its own limit, which turns off only Insights: over 1,000 AI calls in an hour, or more than $5 a month. Each person can also ask 50 questions a day. To turn it back on:

```bash
aws lambda put-function-concurrency --region us-west-2 --function-name maibanc-ai-relay --reserved-concurrent-executions 10
```

## Restoring

Normally, restore from RDS: **Automated backups → Restore to point in time**, then point the stack at the new database.

The daily S3 copies are kept for 30 days. To load one into a new, empty database behind the same stack (it refuses if there is any data):

```bash
for job in '{"job":"migrate"}' '{"job":"restore","key":"<file>.json.gz"}'; do
  aws lambda invoke --region us-west-2 --function-name maibanc-jobs --cli-read-timeout 900 \
    --cli-binary-format raw-in-base64-out --payload "$job" /dev/stdout
done
```
