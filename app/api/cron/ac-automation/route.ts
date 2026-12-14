import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { sendAcCommand } from '@/lib/tuya';

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (
    process.env.CRON_SECRET &&
    authHeader !== `Bearer ${process.env.CRON_SECRET}`
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const now = new Date();
  const lookahead = new Date(now.getTime() + 5 * 60 * 1000);
  const nowIso = now.toISOString();
  const lookaheadIso = lookahead.toISOString();

  const results: Array<{
    bookingId: string;
    roomId: string;
    action: 'ON' | 'OFF' | 'SKIPPED';
    detail?: string;
  }> = [];

  const { data: toTurnOn, error: onError } = await supabaseAdmin
    .from('bookings')
    .select(
      `
      id,
      room_id,
      start_time,
      status,
      rooms!inner (
        tuya_device_id,
        tuya_remote_id,
        ac_default_temp,
        is_active,
        is_paused
      )
    `
    )
    .is('ac_turned_on_at', null)
    .is('cancelled_at', null)
    .in('status', ['confirmed', 'paid', 'in_progress'])
    .lte('start_time', lookaheadIso)
    .gte('start_time', new Date(now.getTime() - 15 * 60 * 1000).toISOString());

  if (onError) {
    return NextResponse.json({ error: onError.message }, { status: 500 });
  }

  for (const booking of toTurnOn ?? []) {
    const room = Array.isArray(booking.rooms) ? booking.rooms[0] : booking.rooms;
    if (!room?.tuya_device_id || !room?.tuya_remote_id || !room.is_active || room.is_paused) {
      continue;
    }

    try {
      await sendAcCommand(
        room.tuya_device_id,
        room.tuya_remote_id,
        'ON',
        room.ac_default_temp ?? 23
      );

      await supabaseAdmin
        .from('bookings')
        .update({ ac_turned_on_at: nowIso })
        .eq('id', booking.id);

      results.push({ bookingId: booking.id, roomId: booking.room_id, action: 'ON' });
    } catch (err) {
      results.push({
        bookingId: booking.id,
        roomId: booking.room_id,
        action: 'SKIPPED',
        detail: err instanceof Error ? err.message : 'Error turning ON',
      });
    }
  }

  const { data: toTurnOff, error: offError } = await supabaseAdmin
    .from('bookings')
    .select(
      `
      id,
      room_id,
      end_time,
      rooms!inner (
        tuya_device_id,
        tuya_remote_id
      )
    `
    )
    .is('ac_turned_off_at', null)
    .is('cancelled_at', null)
    .lte('end_time', nowIso);

  if (offError) {
    return NextResponse.json({ error: offError.message }, { status: 500 });
  }

  for (const booking of toTurnOff ?? []) {
    const room = Array.isArray(booking.rooms) ? booking.rooms[0] : booking.rooms;
    if (!room?.tuya_device_id || !room?.tuya_remote_id) {
      continue;
    }

    const endDate = new Date(booking.end_time);
    const nextWindowLimit = new Date(endDate.getTime() + 10 * 60 * 1000).toISOString();

    const { data: nextBookings } = await supabaseAdmin
      .from('bookings')
      .select('id')
      .eq('room_id', booking.room_id)
      .neq('id', booking.id)
      .is('cancelled_at', null)
      .in('status', ['confirmed', 'paid', 'in_progress'])
      .gte('start_time', booking.end_time)
      .lte('start_time', nextWindowLimit)
      .limit(1);

    if (nextBookings && nextBookings.length > 0) {
      await supabaseAdmin
        .from('bookings')
        .update({ ac_turned_off_at: nowIso })
        .eq('id', booking.id);

      results.push({
        bookingId: booking.id,
        roomId: booking.room_id,
        action: 'SKIPPED',
        detail: 'Next booking starts soon',
      });
      continue;
    }

    try {
      await sendAcCommand(room.tuya_device_id, room.tuya_remote_id, 'OFF');
      await sleep(2500);
      await sendAcCommand(room.tuya_device_id, room.tuya_remote_id, 'OFF');

      await supabaseAdmin
        .from('bookings')
        .update({ ac_turned_off_at: nowIso })
        .eq('id', booking.id);

      results.push({ bookingId: booking.id, roomId: booking.room_id, action: 'OFF' });
    } catch (err) {
      results.push({
        bookingId: booking.id,
        roomId: booking.room_id,
        action: 'SKIPPED',
        detail: err instanceof Error ? err.message : 'Error turning OFF',
      });
    }
  }

  return NextResponse.json({ ok: true, processedAt: nowIso, results });
}