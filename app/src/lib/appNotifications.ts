import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { supabase } from './supabaseClient';

const CHANNEL_ID = 'greenwatch-drives';
const SEEN_PREFIX = 'gw_seen_app_notif_';
let channelReady = false;

function toInt32Id(key: string): number {
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = ((hash << 5) - hash + key.charCodeAt(i)) | 0;
  }
  return (Math.abs(hash) % 2147483000) + 1;
}

export async function initAppNotifications(): Promise<boolean> {
  if (channelReady) return true;

  if (Capacitor.isNativePlatform()) {
    try {
      const perm = await LocalNotifications.checkPermissions();
      if (perm.display !== 'granted') {
        const req = await LocalNotifications.requestPermissions();
        if (req.display !== 'granted') return false;
      }
      await LocalNotifications.createChannel({
        id: CHANNEL_ID,
        name: 'GreenWatch Drive Alerts',
        description: 'Plantation drive announcements and cohort updates',
        importance: 4,
        visibility: 1,
        vibration: true,
      });
      channelReady = true;
      return true;
    } catch (err) {
      console.warn('LocalNotifications init failed:', err);
      return false;
    }
  }

  if (typeof window !== 'undefined' && 'Notification' in window) {
    if (Notification.permission === 'default') {
      await Notification.requestPermission().catch(() => null);
    }
    channelReady = Notification.permission === 'granted';
    return channelReady;
  }

  return false;
}

export async function showAppNotification(
  dedupeKey: string,
  title: string,
  body: string
): Promise<void> {
  if (localStorage.getItem(SEEN_PREFIX + dedupeKey) === '1') return;
  localStorage.setItem(SEEN_PREFIX + dedupeKey, '1');

  const ok = await initAppNotifications();
  if (!ok) return;

  if (Capacitor.isNativePlatform()) {
    try {
      await LocalNotifications.schedule({
        notifications: [
          {
            id: toInt32Id(dedupeKey),
            title,
            body,
            channelId: CHANNEL_ID,
            schedule: { at: new Date(Date.now() + 250) },
            autoCancel: true,
          },
        ],
      });
    } catch (err) {
      console.warn('LocalNotifications schedule failed:', err);
    }
  } else if (
    typeof window !== 'undefined' &&
    'Notification' in window &&
    Notification.permission === 'granted'
  ) {
    new Notification(title, { body });
  }
}

export function startDriveNotificationWatcher(params: {
  organizationId: string;
  userSemester?: number | null;
}): () => void {
  const { organizationId, userSemester } = params;
  if (!organizationId) return () => {};

  void initAppNotifications();

  const matchesSemester = (targetSemesters: unknown): boolean => {
    if (!Array.isArray(targetSemesters) || targetSemesters.length === 0) return true;
    if (!userSemester) return true;
    return targetSemesters.map(Number).includes(Number(userSemester));
  };

  const handleRow = (row: Record<string, unknown>) => {
    if (!row) return;
    if (row.organization_id && String(row.organization_id) !== organizationId) return;
    if (!matchesSemester(row.target_semesters)) return;

    const id = String(row.id ?? row.drive_id ?? '');
    if (!id) return;

    const title = String(row.title || row.drive_title || 'New Plantation Drive');
    const body = String(
      row.message ||
        row.body ||
        `A new plantation drive is scheduled${row.drive_date ? ` on ${row.drive_date}` : ''}. Open GreenWatch to join.`
    );
    void showAppNotification(`notif_${id}`, `GreenWatch: ${title}`, body);
  };

  let seeded = false;
  const seedExisting = async () => {
    const { data } = await supabase
      .from('drive_notifications')
      .select('id')
      .eq('organization_id', organizationId);
    for (const item of data || []) {
      const id = String((item as Record<string, unknown>).id ?? '');
      if (id && !localStorage.getItem(SEEN_PREFIX + `notif_${id}`)) {
        localStorage.setItem(SEEN_PREFIX + `notif_${id}`, '1');
      }
    }
  };
  void seedExisting().finally(() => {
    seeded = true;
  });

  const channel = supabase
    .channel(`gw-app-notifs-${organizationId}`)
    .on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'drive_notifications',
        filter: `organization_id=eq.${organizationId}`,
      },
      (payload) => {
        handleRow((payload.new || {}) as Record<string, unknown>);
      }
    )
    .subscribe();

  const pollTimer = window.setInterval(async () => {
    if (!seeded) return;
    const { data } = await supabase
      .from('drive_notifications')
      .select('*')
      .eq('organization_id', organizationId)
      .order('id', { ascending: false })
      .limit(5);
    for (const row of data || []) {
      handleRow(row as Record<string, unknown>);
    }
  }, 15000);

  return () => {
    window.clearInterval(pollTimer);
    void supabase.removeChannel(channel);
  };
}