import { AdminPageHeader } from './AdminPageHeader';
import axios from 'axios';
import { Hash, Megaphone, RefreshCw, Search, Users } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useSocket } from '../../hooks/useSocket';
import { Channel } from '../../types';
import { ConfirmDialog } from '../ui/ConfirmDialog';

// Shape returned only by GET /api/channels/admin/all — the regular
// GET /api/channels (sidebar listing) doesn't include this.
interface AdminChannel extends Channel {
  _count: { members: number };
  // QA M10: which workspace the channel belongs to.
  workspace?: { id: string; name: string } | null;
}

const SkeletonRow = () => (
  <tr className="animate-pulse">
    <td className="px-6 py-4">
      <div className="flex gap-3 items-center">
        <div className="w-10 h-10 rounded-lg bg-gray-200 shrink-0" />
        <div className="space-y-2">
          <div className="h-3.5 w-32 bg-gray-200 rounded" />
          <div className="h-2.5 w-20 bg-gray-100 rounded" />
        </div>
      </div>
    </td>
    <td className="px-6 py-4"><div className="h-3.5 w-24 bg-gray-100 rounded" /></td>
    <td className="px-6 py-4"><div className="h-5 w-14 bg-gray-100 rounded" /></td>
    <td className="px-6 py-4"><div className="h-5 w-14 bg-gray-100 rounded" /></td>
    <td className="px-6 py-4"><div className="h-3.5 w-16 bg-gray-100 rounded" /></td>
    <td className="px-6 py-4 text-right"><div className="h-3.5 w-12 bg-gray-100 rounded ml-auto" /></td>
  </tr>
);

export const ChannelManagement = () => {
  const { token } = useAuth();
  const socket = useSocket(token);
  const [channels, setChannels] = useState<AdminChannel[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [broadcastTarget, setBroadcastTarget] = useState<AdminChannel | null>(null);
  const [broadcastText, setBroadcastText] = useState('');
  const [broadcasting, setBroadcasting] = useState(false);
  // QA L36: the app's confirmation dialog instead of window.confirm().
  const [deleteTarget, setDeleteTarget] = useState<AdminChannel | null>(null);

  const fetchAllChannels = useCallback(async () => {
    try {
      setLoading(true);
      const res = await axios.get<AdminChannel[]>('/api/channels/admin/all');
      setChannels(res.data);
      setError(null);
    } catch (err) {
      console.error('Failed to fetch channels', err);
      setError('Failed to load channels');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchAllChannels();
  }, [fetchAllChannels]);

  useEffect(() => {
    if (!socket) return;

    const onListUpdated = (data: { action?: string; channelId?: string }) => {
      if (data.action === 'deleted') {
        setChannels(prev => prev.filter(c => c.id !== data.channelId));
        setSuccess('Channel deleted!');
        setTimeout(() => setSuccess(null), 3000);
      }
    };
    const onError = (err: string) => {
      setError(err);
      setTimeout(() => setError(null), 3000);
    };
    socket.on('admin:channel:list:updated', onListUpdated);
    socket.on('error', onError);

    // Only this panel's own listeners: a bare off('error') also removed the socket's other error handlers.
    return () => {
      socket.off('admin:channel:list:updated', onListUpdated);
      socket.off('error', onError);
    };
  }, [socket]);

  // QA M10: matches the channel or its workspace name.
  const filteredChannels = channels.filter((c) => `${c.name ?? ''} ${c.workspace?.name ?? ''}`.toLowerCase().includes(searchTerm.toLowerCase()));

  const handleSendBroadcast = async () => {
    if (!broadcastTarget || !broadcastText.trim()) return;
    setBroadcasting(true);
    try {
      await axios.post('/api/admin/broadcast', { channelId: broadcastTarget.id, content: broadcastText.trim() });
      setSuccess(`Broadcast sent to #${broadcastTarget.name}!`);
      setTimeout(() => setSuccess(null), 3000);
      setBroadcastTarget(null);
      setBroadcastText('');
    } catch (err: any) {
      setError(err.response?.data?.error || 'Failed to send broadcast');
    } finally {
      setBroadcasting(false);
    }
  };

  const handleDeleteChannel = async (channelId: string, channelName: string) => {
    if (channelName.toLowerCase() === 'general') {
      setError('Cannot delete the general channel!');
      setTimeout(() => setError(null), 3000);
      return;
    }

    setDeleteTarget(null);
    try {
      await axios.delete(`/api/channels/${channelId}`);
      setChannels(prev => prev.filter(c => c.id !== channelId));
      setSuccess('Channel deleted!');
      setTimeout(() => setSuccess(null), 3000);
    } catch (err: any) {
      setError(err.response?.data?.error || 'Failed to delete channel');
    }
  };

  return (
    <div className="p-4 sm:p-8 h-full flex flex-col bg-gray-50">
      {error && (
        <div className="mb-4 p-4 bg-red-50 border border-red-200 text-red-700 rounded-lg font-medium">
          <div className="flex justify-between">
            <span>{error}</span>
            <button onClick={() => setError(null)}>×</button>
          </div>
        </div>
      )}

      {success && (
        <div className="mb-4 p-4 bg-green-50 border border-green-200 text-green-700 rounded-lg font-medium">
          {success}
        </div>
      )}

      {/* QA L42: the shared admin header; the search now has an icon like the others. */}
      <AdminPageHeader
        title="Channel Administration"
        description="Every channel in every workspace: its workspace, type, state and members."
        actions={
        <div className="flex flex-wrap gap-3 max-sm:w-full">
          <div className="relative min-w-0 max-sm:flex-1">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" aria-hidden="true" />
            <input
              type="search"
              aria-label="Search channels"
              placeholder="Search channels or workspaces…"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-64 max-w-full max-sm:w-full pointer-coarse:min-h-11 rounded-lg border border-gray-200 py-2 pl-9 pr-3 outline-none transition-all focus:border-violet-500 focus:ring-2 focus:ring-violet-500"
            />
          </div>
          <button
            onClick={fetchAllChannels}
            disabled={loading}
            className="px-4 py-2 pointer-coarse:min-h-11 border border-gray-200 rounded-lg hover:bg-gray-50 flex items-center gap-2 disabled:opacity-60 transition-all"
          >
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
            Refresh
          </button>
        </div>
        }
      />

      {/* shrink-0: the table makes the page scroll instead of being clipped to the space left. */}
      <div className="shrink-0 bg-white border border-gray-200 rounded-lg overflow-hidden">
        {/* Phones: the table scrolls inside the card (its columns used to be cut off, out of reach). */}
        <div className="relative overflow-x-auto">
        <table className="w-full">
          <thead className="border-b bg-gray-50">
            <tr>
              <th className="px-6 py-3 text-left text-xs font-semibold text-gray-700">Channel</th>
              <th className="px-6 py-3 text-left text-xs font-semibold text-gray-700">Workspace</th>
              <th className="px-6 py-3 text-left text-xs font-semibold text-gray-700">Type</th>
              <th className="px-6 py-3 text-left text-xs font-semibold text-gray-700">Status</th>
              <th className="px-6 py-3 text-left text-xs font-semibold text-gray-700">Members</th>
              <th className="px-6 py-3 text-right text-xs font-semibold text-gray-700">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {loading ? (
              Array.from({ length: 5 }).map((_, i) => <SkeletonRow key={i} />)
            ) : filteredChannels.length === 0 ? (
              <tr><td colSpan={6} className="px-6 py-8 text-center text-gray-600">No channels found</td></tr>
            ) : (
              filteredChannels.map((ch) => (
                <tr key={ch.id} className="hover:bg-gray-50">
                  <td className="px-6 py-4">
                    <div className="flex gap-3">
                      <div className="w-10 h-10 rounded-lg bg-violet-500 text-white flex items-center justify-center text-lg shrink-0">
                        {ch.icon && ch.icon !== 'hash' ? ch.icon : <Hash size={18} />}
                      </div>
                      <div>
                        <div className="font-semibold text-gray-900">{ch.name}</div>
                        <div className="text-xs text-gray-400 font-mono">{ch.id.substring(0, 8)}</div>
                      </div>
                    </div>
                  </td>
                  <td className="px-6 py-4 text-sm text-gray-700">{ch.workspace?.name ?? '—'}</td>
                  <td className="px-6 py-4">
                    {/* QA M10: the channel's real visibility (private channels used to show "Public"). */}
                    <span className="px-2 py-1 rounded text-xs bg-blue-100 text-blue-700">
                      {ch.visibility === 'PRIVATE' ? 'Private' : 'Public'}
                    </span>
                  </td>
                  <td className="px-6 py-4">
                    {/* QA M10: archived channels are shown as archived. */}
                    {ch.archivedAt ? (
                      <span className="px-2 py-1 rounded text-xs bg-gray-100 text-gray-600">Archived</span>
                    ) : (
                      <span className="px-2 py-1 rounded text-xs bg-green-100 text-green-700">Active</span>
                    )}
                  </td>
                  <td className="px-6 py-4 text-sm text-gray-700">
                    <div className="flex items-center gap-1.5">
                      <Users size={14} className="text-gray-400" />
                      {ch._count.members} {ch._count.members === 1 ? 'user' : 'users'}
                    </div>
                  </td>
                  <td className="px-6 py-4 text-right">
                    <div className="flex items-center justify-end gap-3">
                      {!ch.isDM && (
                        <button
                          onClick={() => { setBroadcastTarget(ch); setBroadcastText(''); }}
                          className="text-violet-600 hover:text-violet-800 flex items-center gap-1"
                        >
                          <Megaphone size={14} /> Broadcast
                        </button>
                      )}
                      {ch.name?.toLowerCase() !== 'general' ? (
                        <button type="button" onClick={() => setDeleteTarget(ch)} className="text-red-600 hover:text-red-800">Delete</button>
                      ) : (
                        <span className="text-gray-400">Protected</span>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
        </div>
      </div>

      {broadcastTarget && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg shadow-xl w-full max-w-md p-6">
            <h2 className="text-lg font-bold text-gray-900 flex items-center gap-2 mb-1">
              <Megaphone size={18} className="text-violet-600" /> Broadcast to #{broadcastTarget.name}
            </h2>
            <p className="text-sm text-gray-500 mb-4">Posted instantly as you, visible to everyone in the channel.</p>
            <textarea
              autoFocus
              value={broadcastText}
              onChange={(e) => setBroadcastText(e.target.value)}
              rows={4}
              placeholder="Announcement..."
              className="w-full border border-gray-200 rounded-lg px-3 py-2 outline-none focus:ring-2 focus:ring-violet-500 focus:border-violet-500 resize-none"
            />
            <div className="flex justify-end gap-3 mt-4">
              <button
                onClick={() => setBroadcastTarget(null)}
                disabled={broadcasting}
                className="px-4 py-2 rounded-lg text-gray-600 hover:bg-gray-100 disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                onClick={handleSendBroadcast}
                disabled={broadcasting || !broadcastText.trim()}
                className="px-4 py-2 rounded-lg bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-60"
              >
                {broadcasting ? 'Sending...' : 'Send Broadcast'}
              </button>
            </div>
          </div>
        </div>
      )}
      {deleteTarget && (
        <ConfirmDialog
          title={`Delete #${deleteTarget.name}?`}
          message={`This deletes the channel${deleteTarget.workspace ? ` in ${deleteTarget.workspace.name}` : ''} and its messages for everyone. It can't be undone.`}
          confirmLabel="Delete channel"
          tone="danger"
          onConfirm={() => handleDeleteChannel(deleteTarget.id, deleteTarget.name || '')}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
};
