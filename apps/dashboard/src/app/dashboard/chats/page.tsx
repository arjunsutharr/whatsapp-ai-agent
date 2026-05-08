"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import Link from "next/link";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Search, Bot, User, PauseCircle, CheckCircle } from "lucide-react";
import { api } from "@/lib/api";

function formatPhoneDisplay(phone: string): string {
  // Handle LID JIDs (e.g. "68234246115380") — not a real phone number
  if (phone.length > 12) return phone;
  // Format: +91 75979 50508
  if (phone.length >= 10) {
    const cc = phone.slice(0, phone.length - 10);
    const rest = phone.slice(phone.length - 10);
    return `+${cc} ${rest.slice(0, 5)} ${rest.slice(5)}`;
  }
  return `+${phone}`;
}

const STATUS_CONFIG: Record<string, { label: string; color: string; icon: any }> = {
  AI_ACTIVE: { label: "AI", color: "bg-emerald-500/10 text-emerald-400 border-emerald-500/20", icon: Bot },
  HUMAN_ACTIVE: { label: "Human", color: "bg-blue-500/10 text-blue-400 border-blue-500/20", icon: User },
  PAUSED: { label: "Paused", color: "bg-amber-500/10 text-amber-400 border-amber-500/20", icon: PauseCircle },
  RESOLVED: { label: "Resolved", color: "bg-zinc-500/10 text-zinc-400 border-zinc-500/20", icon: CheckCircle },
};

export default function ChatsPage() {
  const [chats, setChats] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const searchRef = useRef(search);
  const filterRef = useRef(statusFilter);

  // Keep refs in sync for polling closure
  searchRef.current = search;
  filterRef.current = statusFilter;

  const fetchChats = useCallback(async (showLoading = false) => {
    const token = localStorage.getItem("token");
    if (!token) return;
    if (showLoading) setLoading(true);
    try {
      const params: Record<string, string> = {};
      if (searchRef.current) params.search = searchRef.current;
      if (filterRef.current) params.status = filterRef.current;
      const res = await api.getChats(token, params);
      if (res.success) setChats(res.data);
    } catch { /* ignore */ }
    finally { setLoading(false); }
  }, []);

  // Initial fetch + refetch when filters change
  useEffect(() => {
    fetchChats(true);
  }, [search, statusFilter, fetchChats]);

  // Poll for updates every 5 seconds
  useEffect(() => {
    const interval = setInterval(() => fetchChats(false), 5000);
    return () => clearInterval(interval);
  }, [fetchChats]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Conversations</h1>
        <p className="text-muted-foreground">Manage your WhatsApp conversations</p>
      </div>

      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input placeholder="Search by phone or name..." className="pl-10" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="flex gap-2">
          {["", "AI_ACTIVE", "HUMAN_ACTIVE", "PAUSED", "RESOLVED"].map((s) => (
            <Button key={s} variant={statusFilter === s ? "secondary" : "outline"} size="sm" onClick={() => setStatusFilter(s)} className={statusFilter === s ? "bg-emerald-500/10 text-emerald-400" : ""}>
              {s ? STATUS_CONFIG[s]?.label : "All"}
            </Button>
          ))}
        </div>
      </div>

      <div className="space-y-2">
        {loading ? Array.from({ length: 5 }).map((_, i) => (
          <Card key={i} className="p-4"><div className="flex gap-3"><Skeleton className="w-10 h-10 rounded-full" /><div className="flex-1"><Skeleton className="h-4 w-32 mb-2" /><Skeleton className="h-3 w-48" /></div></div></Card>
        )) : chats.length === 0 ? (
          <Card className="p-12 text-center text-muted-foreground">No conversations found</Card>
        ) : chats.map((chat) => {
          const cfg = STATUS_CONFIG[chat.status] || STATUS_CONFIG.AI_ACTIVE;
          const StatusIcon = cfg.icon;
          const displayName = chat.customerName || formatPhoneDisplay(chat.phoneNumber);
          const displayPhone = formatPhoneDisplay(chat.phoneNumber);
          return (
            <Link key={chat.id} href={`/dashboard/chats/${chat.id}`}>
              <Card className="p-4 hover:bg-card/70 transition-colors cursor-pointer border-border/50">
                <div className="flex items-center gap-4">
                  <div className="w-10 h-10 rounded-full bg-muted flex items-center justify-center text-sm font-medium">
                    {chat.customerName?.[0]?.toUpperCase() || chat.phoneNumber.slice(-2)}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-sm">{displayName}</span>
                      {chat.unreadCount > 0 && <Badge className="bg-emerald-500 text-white text-xs h-5 px-1.5">{chat.unreadCount}</Badge>}
                    </div>
                    {chat.customerName && (
                      <p className="text-xs text-muted-foreground/70 mt-0.5">{displayPhone}</p>
                    )}
                    <p className="text-xs text-muted-foreground truncate mt-0.5">{chat.lastMessage || "No messages"}</p>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <Badge variant="outline" className={`text-xs ${cfg.color}`}><StatusIcon className="w-3 h-3 mr-1" />{cfg.label}</Badge>
                    {chat.lastMessageAt && <span className="text-xs text-muted-foreground">{new Date(chat.lastMessageAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>}
                  </div>
                </div>
              </Card>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
