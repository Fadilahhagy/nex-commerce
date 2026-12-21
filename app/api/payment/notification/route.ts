import { NextResponse } from "next/server";
import { createHash, timingSafeEqual } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

export async function POST(request: Request) {
  console.log("MIDTRANS WEBHOOK HIT:", request.url);

  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON payload." },
        { status: 400 }
      );
    }

    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json(
        { error: "Invalid notification payload." },
        { status: 400 }
      );
    }

    const serverKey = process.env.MIDTRANS_SERVER_KEY;
    if (!serverKey) {
      console.error("Webhook environment variables belum lengkap.");
      return NextResponse.json(
        { error: "Server configuration error." },
        { status: 500 }
      );
    }

    const {
      order_id,
      status_code,
      gross_amount,
      signature_key,
      transaction_status,
      transaction_id,
      payment_type,
      fraud_status,
    } = body as Record<string, unknown>;

    if (
      typeof order_id !== "string" ||
      typeof status_code !== "string" ||
      typeof gross_amount !== "string" ||
      typeof signature_key !== "string" ||
      !/^\d+(\.\d{1,2})?$/.test(gross_amount)
    ) {
      return NextResponse.json(
        { error: "Invalid notification." },
        { status: 400 }
      );
    }

    // 1. Verifikasi signature dari Midtrans.
    if (!/^[0-9a-f]{128}$/i.test(signature_key)) {
      return NextResponse.json(
        { error: "Invalid signature." },
        { status: 403 }
      );
    }

    const expectedSignature = createHash("sha512")
      .update(order_id + status_code + gross_amount + serverKey)
      .digest("hex");

    const received = Buffer.from(signature_key, "hex");
    const expected = Buffer.from(expectedSignature, "hex");

    if (
      received.length !== expected.length ||
      !timingSafeEqual(received, expected)
    ) {
      return NextResponse.json(
        { error: "Invalid signature." },
        { status: 403 }
      );
    }

    // 2. Gunakan Supabase admin hanya di server.
    const supabase = createAdminClient();

    // 3. Cari order berdasarkan ID transaksi Midtrans.
    const { data: order, error: orderError } = await supabase
      .from("orders")
      .select("id, status, total_amount, payment_status")
      .eq("midtrans_order_id", order_id)
      .maybeSingle();

    if (orderError) {
      console.error("Order lookup failed:", orderError.message);
      return NextResponse.json(
        { error: "Failed to find order." },
        { status: 500 }
      );
    }

    if (!order) {
      if (order_id.startsWith("payment_notif_test_")) {
        console.log("Midtrans test notification received.");
        return NextResponse.json({
          received: true,
          message: "Test notification received.",
        });
      }

      console.error("Order not found for Midtrans order_id:", order_id);
      return NextResponse.json(
        { error: "Order not found." },
        { status: 404 }
      );
    }

    // 4. Pastikan nominal yang dikirim cocok dengan database.
    const expectedAmount = Number(order.total_amount);
    const receivedAmount = Number(gross_amount);

    if (
      !Number.isFinite(receivedAmount) ||
      receivedAmount !== expectedAmount
    ) {
      return NextResponse.json(
        { error: "Transaction amount mismatch." },
        { status: 400 }
      );
    }

    // 5. Petakan status dari Midtrans.
    let paymentStatus:
      | "pending"
      | "paid"
      | "failed"
      | "expired"
      | "refunded"
      | null = null;

    if (transaction_status === "settlement") {
      paymentStatus = "paid";
    } else if (transaction_status === "capture") {
      if (fraud_status === "accept") {
        paymentStatus = "paid";
      } else if (fraud_status === "deny") {
        paymentStatus = "failed";
      } else if (fraud_status === "challenge") {
        console.warn("Midtrans capture fraud challenge received:", order_id);
        return NextResponse.json({ received: true });
      }
    } else if (transaction_status === "pending") {
      paymentStatus = "pending";
    } else if (
      transaction_status === "deny" ||
      transaction_status === "failure" ||
      transaction_status === "cancel"
    ) {
      paymentStatus = "failed";
    } else if (transaction_status === "expire") {
      paymentStatus = "expired";
    } else if (
      transaction_status === "refund" ||
      transaction_status === "partial_refund"
    ) {
      paymentStatus = "refunded";
    }

    if (!paymentStatus) {
      return NextResponse.json({ received: true });
    }

    // Jangan biarkan notifikasi out-of-order menimpa status terminal,
    // dan jangan turunkan status yang sudah dibayar kecuali refund.
    const terminalStatuses = new Set(["expired", "failed", "refunded"]);
    if (
      terminalStatuses.has(order.payment_status) ||
      (order.payment_status === "paid" && paymentStatus !== "refunded")
    ) {
      return NextResponse.json({ received: true });
    }

    const updates: Record<string, string> = {
      payment_status: paymentStatus,
    };

    if (typeof transaction_id === "string" && transaction_id.length > 0) {
      updates.midtrans_transaction_id = transaction_id;
    }

    if (typeof payment_type === "string" && payment_type.length > 0) {
      updates.payment_method = payment_type;
    }

    if (paymentStatus === "paid") {
      updates.paid_at = new Date().toISOString();
      updates.status = "paid";
    } else if (
      (paymentStatus === "failed" || paymentStatus === "expired") &&
      order.status === "pending"
    ) {
      updates.status = "cancelled";
    }

    // 6. Simpan perubahan ke database dengan optimistic lock pada payment_status.
    const { data: updatedRows, error: updateError } = await supabase
      .from("orders")
      .update(updates)
      .eq("id", order.id)
      .eq("midtrans_order_id", order_id)
      .eq("payment_status", order.payment_status)
      .select("id");

    if (updateError) {
      console.error("Payment update failed:", updateError.message);
      return NextResponse.json(
        { error: "Failed to update payment." },
        { status: 500 }
      );
    }

    if (!updatedRows || updatedRows.length === 0) {
      return NextResponse.json(
        { error: "Order payment state conflict." },
        { status: 409 }
      );
    }

    return NextResponse.json({ received: true });
  } catch (error) {
    console.error("Midtrans webhook error:", error);
    return NextResponse.json(
      { error: "Notification processing failed." },
      { status: 500 }
    );
  }
}
