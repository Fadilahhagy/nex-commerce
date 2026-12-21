import { NextResponse } from "next/server";
import MidtransClient from "midtrans-client";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function createSnapClient() {
  const serverKey = process.env.MIDTRANS_SERVER_KEY;
  if (!serverKey) {
    throw new Error("MIDTRANS_SERVER_KEY is not configured.");
  }

  return new MidtransClient.Snap({
    isProduction: process.env.MIDTRANS_IS_PRODUCTION === "true",
    serverKey,
    clientKey: process.env.NEXT_PUBLIC_MIDTRANS_CLIENT_KEY,
  });
}

export async function POST(request: Request) {
  try {
    const supabase = await createClient();

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json(
        { error: "Silakan login terlebih dahulu." },
        { status: 401 }
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Payload JSON tidak valid." },
        { status: 400 }
      );
    }

    const orderId =
      body && typeof body === "object" && "orderId" in body
        ? (body as { orderId: unknown }).orderId
        : null;

    if (typeof orderId !== "string" || !UUID_REGEX.test(orderId)) {
      return NextResponse.json(
        { error: "ID pesanan tidak valid." },
        { status: 400 }
      );
    }

    const { data: order, error: orderError } = await supabase
      .from("orders")
      .select(
        "id, user_id, status, total_amount, payment_status, midtrans_order_id, midtrans_snap_token"
      )
      .eq("id", orderId)
      .eq("user_id", user.id)
      .maybeSingle();

    if (orderError) {
      console.error("Order query failed:", orderError.message);
      return NextResponse.json(
        { error: "Gagal mengambil pesanan." },
        { status: 500 }
      );
    }

    if (!order || order.user_id !== user.id) {
      return NextResponse.json(
        { error: "Pesanan tidak ditemukan." },
        { status: 404 }
      );
    }

    if (
      order.status !== "pending" ||
      !["unpaid", "pending"].includes(order.payment_status)
    ) {
      return NextResponse.json(
        { error: "Pesanan ini tidak bisa dibayar." },
        { status: 400 }
      );
    }

    const amount = Number(order.total_amount);

    if (!Number.isSafeInteger(amount) || amount <= 0) {
      return NextResponse.json(
        { error: "Total pembayaran tidak valid." },
        { status: 400 }
      );
    }

    const isProduction = process.env.MIDTRANS_IS_PRODUCTION === "true";
    const snapBaseUrl = isProduction
      ? "https://app.midtrans.com/snap/v2/vtweb"
      : "https://app.sandbox.midtrans.com/snap/v2/vtweb";

    // Jika token sudah tersimpan, gunakan kembali transaksi yang sama.
    if (order.midtrans_order_id && order.midtrans_snap_token) {
      return NextResponse.json({
        token: order.midtrans_snap_token,
        redirectUrl: `${snapBaseUrl}/${order.midtrans_snap_token}`,
      });
    }

    if (order.midtrans_order_id) {
      return NextResponse.json(
        {
          error:
            "Transaksi sudah tercatat tetapi token tidak tersedia. Perlu pemeriksaan transaksi sebelum mencoba lagi.",
        },
        { status: 409 }
      );
    }

    const admin = createAdminClient();
    const midtransOrderId = `NEXUS-${crypto.randomUUID()}`;

    // a. Claim atomik midtrans_order_id sebelum memanggil Midtrans Snap
    const { data: claimedOrder, error: claimError } = await admin
      .from("orders")
      .update({
        midtrans_order_id: midtransOrderId,
        payment_status: "pending",
      })
      .eq("id", order.id)
      .eq("user_id", user.id)
      .eq("status", "pending")
      .in("payment_status", ["unpaid", "pending"])
      .is("midtrans_order_id", null)
      .select("id")
      .maybeSingle();

    if (claimError) {
      console.error("Claim midtrans_order_id failed:", claimError.message);
      return NextResponse.json(
        { error: "Gagal memulai transaksi pembayaran." },
        { status: 500 }
      );
    }

    if (!claimedOrder) {
      return NextResponse.json(
        { error: "Transaksi pembayaran sudah dibuat atau sedang diproses." },
        { status: 409 }
      );
    }

    const snap = createSnapClient();

    const transaction = await snap.createTransaction({
      transaction_details: {
        order_id: midtransOrderId,
        gross_amount: amount,
      },
      credit_card: {
        secure: true,
      },
    });

    // b. Simpan midtrans_snap_token setelah transaksi Midtrans berhasil dibuat
    const { data: updatedOrder, error: updateError } = await admin
      .from("orders")
      .update({
        midtrans_snap_token: transaction.token,
      })
      .eq("id", order.id)
      .eq("user_id", user.id)
      .eq("midtrans_order_id", midtransOrderId)
      .select("id")
      .maybeSingle();

    if (updateError || !updatedOrder) {
      console.error("Payment token update failed:", {
        error: updateError?.message,
        code: updateError?.code,
      });

      return NextResponse.json(
        {
          error:
            "Transaksi dibuat, tetapi gagal menyimpan token pembayaran. Silakan muat ulang halaman.",
        },
        { status: 500 }
      );
    }

    return NextResponse.json({
      token: transaction.token,
      redirectUrl: transaction.redirect_url,
    });
  } catch (error) {
    console.error("Midtrans create transaction failed:", error);

    return NextResponse.json(
      { error: "Gagal membuat transaksi pembayaran." },
      { status: 500 }
    );
  }
}
