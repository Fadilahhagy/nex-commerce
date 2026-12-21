import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function DELETE(
  _request: Request,
  { params }: RouteContext
) {
  try {
    const { id } = await params;

    if (!UUID_REGEX.test(id)) {
      return NextResponse.json(
        { error: "ID pesanan tidak valid." },
        { status: 400 }
      );
    }

    const supabase = await createClient();

    // 1. Pastikan user sudah login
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

    // 2. Pastikan order milik user
    const { data: order, error: orderError } = await supabase
      .from("orders")
      .select("id, user_id, status, payment_status, midtrans_order_id")
      .eq("id", id)
      .eq("user_id", user.id)
      .maybeSingle();

    if (orderError) {
      console.error("Order lookup failed:", orderError.message);
      return NextResponse.json(
        { error: "Gagal memeriksa pesanan." },
        { status: 500 }
      );
    }

    if (!order || order.user_id !== user.id) {
      return NextResponse.json(
        { error: "Order tidak ditemukan atau tidak memiliki akses." },
        { status: 404 }
      );
    }

    // 3. Tolak jika order pending sudah memiliki transaksi Midtrans aktif
    if (order.status === "pending" && order.midtrans_order_id) {
      return NextResponse.json(
        { error: "Pesanan dengan transaksi pembayaran aktif tidak dapat dihapus." },
        { status: 409 }
      );
    }

    // 4. Validasi status order & payment_status
    if (
      (order.status !== "pending" && order.status !== "cancelled") ||
      order.payment_status === "paid" ||
      order.payment_status === "refunded"
    ) {
      return NextResponse.json(
        {
          error:
            "Hanya order yang pending atau dibatalkan dan belum dibayar yang dapat dihapus.",
        },
        { status: 400 }
      );
    }

    // 5. Hapus order secara atomik memakai admin client (order_items ikut terhapus via ON DELETE CASCADE)
    const admin = createAdminClient();
    let deleteQuery = admin
      .from("orders")
      .delete()
      .eq("id", order.id)
      .eq("user_id", user.id)
      .in("status", ["pending", "cancelled"])
      .not("payment_status", "in", "(paid,refunded)");

    if (order.midtrans_order_id === null) {
      deleteQuery = deleteQuery.is("midtrans_order_id", null);
    } else {
      deleteQuery = deleteQuery.eq("midtrans_order_id", order.midtrans_order_id);
    }

    const { data: deletedOrder, error: deleteError } = await deleteQuery
      .select("id")
      .maybeSingle();

    if (deleteError) {
      console.error("Delete order failed:", deleteError.message);
      return NextResponse.json(
        { error: "Gagal menghapus order." },
        { status: 500 }
      );
    }

    if (!deletedOrder) {
      return NextResponse.json(
        { error: "Status pesanan telah berubah dan tidak dapat dihapus." },
        { status: 409 }
      );
    }

    return NextResponse.json({
      success: true,
      message: "Order berhasil dihapus.",
    });
  } catch (error) {
    console.error("Delete order error:", error);
    return NextResponse.json(
      { error: "Terjadi kesalahan server saat menghapus order." },
      { status: 500 }
    );
  }
}
