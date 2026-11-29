import React, { useState } from 'react';
import { useAuth } from '../auth';

/**
 * In-portal video manual: the narrated walkthroughs of every menu item,
 * per role, produced as MP4s and served from /videos/ (frontend/public/videos).
 *
 * Each card plays inline with the native player (preload="metadata" so the
 * videos do not start downloading at once). If a file has not been uploaded
 * yet, the card says so plainly instead of showing a broken player.
 *
 * Only the films published for the SIGNED-IN ROLE are listed: a resident
 * never sees staff films, and each officer sees only the desks they run.
 * (The files themselves are public URLs; this page simply does not advertise
 * films that do not apply to the viewer.)
 *
 * The service worker never caches /videos/* (see sw.js), so re-uploading a
 * corrected video reaches everyone immediately and phones do not spend their
 * cache quota on media.
 */
const VIDEOS = [
  {
    file: 'resident-manual.mp4',
    title: 'Resident video manual',
    roles: ['member'],
    length: '7 min 06 s',
    blurb: 'Every resident menu item in order: Dashboard, My Account, My Statement, Maintenance, Gate Access, Minutes, Board, Chat, Pages and Profile — what each one is for and exactly what you must do there, including paying several months in one payment.',
  },
  {
    file: 'admin-manual.mp4',
    title: 'Administrator video manual',
    roles: ['admin'],
    length: '4 min 01 s',
    blurb: "The admin's side of the house: the household register, logins and User Management, operations oversight, the audit-log golden rule and where every fix lives.",
  },
  {
    file: 'treasurer-manual.mp4',
    title: 'Treasurer video manual',
    roles: ['treasurer'],
    length: '4 min 12 s',
    blurb: "The money cycle: generating monthly bills, recording offline payments oldest-first, expenses, reports with opening balances, and the Monday ritual that keeps books defensible.",
  },
  {
    file: 'secretary-manual.mp4',
    title: 'Secretary video manual',
    roles: ['secretary'],
    length: '3 min 00 s',
    blurb: 'Broadcasting official messages, publishing minutes and board notices, and the support menus that keep you reachable.',
  },
  {
    file: 'facility-manual.mp4',
    title: 'Facility officer video manual',
    roles: ['facility'],
    length: '1 min 50 s',
    blurb: 'The maintenance queue: daily discipline, honest statuses, duplicate faults and the history that proves your desk delivered.',
  },
  {
    file: 'gate-manual.mp4',
    title: 'Gate officer video manual',
    roles: ['gate'],
    length: '1 min 44 s',
    blurb: 'The gate desk: matching visitor codes against the live list, refusing expired and revoked codes, and the rules that protect you.',
  },
];

const ROLE_LABEL = {
  member: 'Residents',
  admin: 'Admin',
  treasurer: 'Treasurer',
  secretary: 'Secretary',
  facility: 'Facility',
  gate: 'Gate',
};

function VideoCard({ video }) {
  const [missing, setMissing] = useState(false);
  return (
    <div style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: 16, padding: 20, boxShadow: '0 1px 3px rgba(0,0,0,.04)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 6 }}>
        <h3 style={{ margin: 0, fontSize: '1.05rem', color: '#111827' }}>{video.title}</h3>
        <span style={{ fontSize: '.7rem', fontWeight: 700, letterSpacing: '.06em', textTransform: 'uppercase', color: '#4f46e5', background: '#eef2ff', border: '1px solid #c7d2fe', borderRadius: 999, padding: '2px 10px' }}>
          {video.roles.map((r) => ROLE_LABEL[r]).join(' · ')}
        </span>
        <span style={{ fontSize: '.75rem', color: '#6b7280' }}>{video.length}</span>
      </div>
      <p style={{ margin: '0 0 12px', color: '#6b7280', fontSize: '.9rem', lineHeight: 1.5 }}>{video.blurb}</p>
      {missing ? (
        <div style={{ padding: 14, border: '1px dashed #fdba74', background: '#fff7ed', borderRadius: 10, color: '#7c2d12', fontSize: '.85rem' }}>
          This video file is not on the server yet. Ask the admin to add <code>frontend/public/videos/{video.file}</code> and redeploy.
        </div>
      ) : (
        <video
          controls
          preload="metadata"
          playsInline
          onError={() => setMissing(true)}
          src={`/videos/${video.file}`}
          style={{ width: '100%', borderRadius: 10, background: '#0f172a', aspectRatio: '16 / 9' }}
        />
      )}
    </div>
  );
}

export default function VideoManual() {
  const { user } = useAuth();
  // Only the films published for the signed-in role: a resident never sees
  // staff films, and each officer sees only the desks they actually run.
  const mine = VIDEOS.filter((v) => v.roles.includes(user?.role));

  return (
    <div style={{ maxWidth: 900, margin: '0 auto', padding: '32px 24px' }}>
      <h1 style={{ margin: '0 0 8px', fontSize: '1.9rem', fontWeight: 700, color: '#111827' }}>Video manual</h1>
      <p style={{ margin: '0 0 24px', color: '#6b7280', fontSize: '1rem', lineHeight: 1.6 }}>
        Short narrated films that walk every menu item on your screen and tell you what to do on each.
        The films listed here are the ones published for your role.
      </p>

      {mine.length === 0 && (
        <div style={{ padding: 16, border: '1px dashed #c7d2fe', background: '#eef2ff', borderRadius: 12, color: '#3730a3', fontSize: '.9rem' }}>
          No film has been published for your role yet. Ask the administrator if you believe this is a mistake.
        </div>
      )}

      <div style={{ display: 'grid', gap: 20 }}>
        {mine.map((v) => <VideoCard key={v.file} video={v} />)}
      </div>
    </div>
  );
}
