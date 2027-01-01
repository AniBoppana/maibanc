import { PrismaClient, type Prisma } from "@prisma/client";

declare global {
  // eslint-disable-next-line no-var
  var __prisma: ReturnType<typeof createClient> | undefined;
}

function num(value: Prisma.Decimal): number;
function num(value: Prisma.Decimal | null): number | null;
function num(value: Prisma.Decimal | null) {
  return value === null ? null : value.toNumber();
}

/**
 * The database stores exact decimals; the app and its JSON use numbers, which
 * hold any amount of up to 15 digits without loss. Add sums up with sumMoney
 * (services/money.ts), never with `+`. Every Decimal column must be listed here
 * (test/money.test.ts checks).
 */
function createClient() {
  const client = new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });
  return client.$extends({
    result: {
      account: {
        currentBalance: { needs: { currentBalance: true }, compute: (r) => num(r.currentBalance) },
        availableBalance: { needs: { availableBalance: true }, compute: (r) => num(r.availableBalance) },
      },
      balanceSnapshot: { balance: { needs: { balance: true }, compute: (r) => num(r.balance) } },
      security: { closePrice: { needs: { closePrice: true }, compute: (r) => num(r.closePrice) } },
      holding: {
        quantity: { needs: { quantity: true }, compute: (r) => num(r.quantity) },
        costBasis: { needs: { costBasis: true }, compute: (r) => num(r.costBasis) },
        institutionValue: { needs: { institutionValue: true }, compute: (r) => num(r.institutionValue) },
        institutionPrice: { needs: { institutionPrice: true }, compute: (r) => num(r.institutionPrice) },
      },
      transaction: { amount: { needs: { amount: true }, compute: (r) => num(r.amount) } },
      transactionSplit: { amount: { needs: { amount: true }, compute: (r) => num(r.amount) } },
      savingsGoal: {
        targetAmount: { needs: { targetAmount: true }, compute: (r) => num(r.targetAmount) },
        currentAmount: { needs: { currentAmount: true }, compute: (r) => num(r.currentAmount) },
      },
      budget: {
        amount: { needs: { amount: true }, compute: (r) => num(r.amount) },
        carryIn: { needs: { carryIn: true }, compute: (r) => num(r.carryIn) },
      },
      bill: { amount: { needs: { amount: true }, compute: (r) => num(r.amount) } },
      billPayment: { amount: { needs: { amount: true }, compute: (r) => num(r.amount) } },
      billPartPayment: { amount: { needs: { amount: true }, compute: (r) => num(r.amount) } },
      reconciliation: {
        openingBalance: { needs: { openingBalance: true }, compute: (r) => num(r.openingBalance) },
        closingBalance: { needs: { closingBalance: true }, compute: (r) => num(r.closingBalance) },
      },
      debtTerms: {
        annualRate: { needs: { annualRate: true }, compute: (r) => num(r.annualRate) },
        minimumPayment: { needs: { minimumPayment: true }, compute: (r) => num(r.minimumPayment) },
        originalAmount: { needs: { originalAmount: true }, compute: (r) => num(r.originalAmount) },
      },
      businessSettings: {
        taxRate: { needs: { taxRate: true }, compute: (r) => num(r.taxRate) },
      },
      invoice: {
        taxRate: { needs: { taxRate: true }, compute: (r) => num(r.taxRate) },
        discountValue: { needs: { discountValue: true }, compute: (r) => num(r.discountValue) },
        subtotal: { needs: { subtotal: true }, compute: (r) => num(r.subtotal) },
        discount: { needs: { discount: true }, compute: (r) => num(r.discount) },
        tax: { needs: { tax: true }, compute: (r) => num(r.tax) },
        total: { needs: { total: true }, compute: (r) => num(r.total) },
      },
      invoiceLine: {
        quantity: { needs: { quantity: true }, compute: (r) => num(r.quantity) },
        unitPrice: { needs: { unitPrice: true }, compute: (r) => num(r.unitPrice) },
        amount: { needs: { amount: true }, compute: (r) => num(r.amount) },
      },
      invoicePayment: {
        amount: { needs: { amount: true }, compute: (r) => num(r.amount) },
      },
      mileageTrip: { miles: { needs: { miles: true }, compute: (r) => num(r.miles) } },
      mileageRate: { rate: { needs: { rate: true }, compute: (r) => num(r.rate) } },
    },
  });
}

export const prisma = global.__prisma ?? createClient();
export type Db = typeof prisma;

if (process.env.NODE_ENV === "development") {
  global.__prisma = prisma;
}
