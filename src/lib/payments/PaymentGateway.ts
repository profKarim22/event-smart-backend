import crypto from "node:crypto";
import type { PaymentProvider } from "../../generated/prisma/client.js";

export interface ProcessPaymentInput {
  bookingId: number;
  amount: number;
  simulate?: "success" | "fail";
}

export interface PaymentGatewayResult {
  success: boolean;
  provider: PaymentProvider;
  providerReference?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface PaymentGateway {
  processPayment(input: ProcessPaymentInput): Promise<PaymentGatewayResult>;
  refundPayment(providerReference: string, amount: number): Promise<boolean>;
}

export class MockPaymentGateway implements PaymentGateway {
  async processPayment(input: ProcessPaymentInput): Promise<PaymentGatewayResult> {
    if (input.simulate === "fail") {
      return {
        success: false,
        provider: "MOCK",
        errorCode: "PAYMENT_SIMULATION_FAILED",
        errorMessage: "Simulated payment failure (insufficient funds or bank rejection)",
      };
    }

    const providerReference = `mock_pay_${crypto.randomUUID()}`;
    return {
      success: true,
      provider: "MOCK",
      providerReference,
    };
  }

  async refundPayment(providerReference: string, _amount: number): Promise<boolean> {
    console.log(`[MockPaymentGateway] Refunded payment ${providerReference}`);
    return true;
  }
}

export const paymentGateway: PaymentGateway = new MockPaymentGateway();
