import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { sendAcCommand } from '@/lib/tuya';

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const VALID_STATUSES = ['confirmed', 'paid', 'in_progress'];
const IDLE_SWEEP_INTERVAL_MS = 30 * 60 * 1000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function getBrazilHour(date: Date): number {
  return Number(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Sao_Paulo',
      hour: '2-digit',
      hourCycle: 'h23',
    }).format(date)
  );
}

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (
    process.env.CRON_SECRET &&
    authHeader !== `Bearer ${process.env.CRON_SECRET}`
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const onLookaheadIso = new Date(now.getTime() + 5 * 60 * 1000).toISOString();
  const idleLookaheadIso = new Date(now.getTime() + 10 * 60 * 1000).toISOString();
  const recentEndCutoffIso = new Date(now.getTime() - 60 * 60 * 1000).toISOString();

  const results: Array<{
    bookingId?: string;
    roomId: string;
    action: 'ON' | 'OFF' | 'IDLE_OFF' | 'SKIPPED';
    detail?: string;
  }> = [];

  const { data: toTurnOn, error: onError } = await supabaseAdmin
    .from('bookings')
    .select(
      `
      id,
      room_id,
      start_time,
      end_time,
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
    .in('status', VALID_STATUSES)
    .lte('start_time', onLookaheadIso)
    .gt('end_time', nowIso);

  if (onError) {
    return NextResponse.json({ error: onError.message }, { status: 500 });
  }

  for (const booking of toTurnOn ?? []) {
    const room = Array.isArray(booking.rooms) ? booking.rooms[0] : booking.rooms;
    if (
      !room?.tuya_device_id ||
      !room?.tuya_remote_id ||
      !room.is_active ||
      room.is_paused
    ) {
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
    .in('status', VALID_STATUSES)
    .lte('end_time', nowIso)
    .gte('end_time', recentEndCutoffIso);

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
      .in('status', VALID_STATUSES)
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

      await supabaseAdmin
        .from('rooms')
        .update({ ac_last_idle_off_at: nowIso })
        .eq('id', booking.room_id);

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

  const brHour = getBrazilHour(now);
  if (brHour >= 7 && brHour <= 22) {
    const { data: automatedRooms, error: roomsError } = await supabaseAdmin
      .from('rooms')
      .select('id, tuya_device_id, tuya_remote_id, ac_last_idle_off_at')
      .eq('is_active', true)
      .or('is_paused.is.null,is_paused.eq.false')
      .not('tuya_device_id', 'is', null)
      .not('tuya_remote_id', 'is', null);

    if (roomsError) {
      return NextResponse.json({ error: roomsError.message }, { status: 500 });
    }

    for (const room of automatedRooms ?? []) {
      const lastIdleOff = room.ac_last_idle_off_at
        ? new Date(room.ac_last_idle_off_at).getTime()
        : 0;

      if (now.getTime() - lastIdleOff < IDLE_SWEEP_INTERVAL_MS) {
        continue;
      }

      const { data: activeOrUpcoming } = await supabaseAdmin
        .from('bookings')
        .select('id')
        .eq('room_id', room.id)
        .is('cancelled_at', null)
        .in('status', VALID_STATUSES)
        .lte('start_time', idleLookaheadIso)
        .gt('end_time', nowIso)
        .limit(1);

      if (activeOrUpcoming && activeOrUpcoming.length > 0) {
        continue;
      }

      try {
        await sendAcCommand(room.tuya_device_id!, room.tuya_remote_id!, 'OFF');

        await supabaseAdmin
          .from('rooms')
          .update({ ac_last_idle_off_at: nowIso })
          .eq('id', room.id);

        results.push({ roomId: room.id, action: 'IDLE_OFF' });
      } catch (err) {
        results.push({
          roomId: room.id,
          action: 'SKIPPED',
          detail: err instanceof Error ? err.message : 'Error in idle sweep',
        });
      }
    }
  }

  return NextResponse.json({ ok: true, processedAt: nowIso, results });
}