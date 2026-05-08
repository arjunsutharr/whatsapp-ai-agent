"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter, usePathname } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import {
  LayoutDashboard, MessageSquare, Settings, LogOut, Bot,
  Wifi, WifiOff, AlertTriangle, Smartphone, BookOpen, ScrollText,
  CalendarDays,
} from "lucide-react";
import { useSSE } from "@/hooks/use-sse";

const NAV = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/dashboard/connect", label: "Connect", icon: Smartphone },
  { href: "/dashboard/chats", label: "Chats", icon: MessageSquare },
  { href: "/dashboard/booking", label: "Booking", icon: CalendarDays },
  { href: "/dashboard/knowledge", label: "Knowledge", icon: BookOpen },
  { href: "/dashboard/audit", label: "Audit Logs", icon: ScrollText },
  { href: "/dashboard/settings", label: "Settings", icon: Settings },
];
import { api } from "@/lib/api";

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [token, setToken] = useState<string | null>(null);
  const [sseConnected, setSseConnected] = useState(false);
  const [waStatus, setWaStatus] = useState("disconnected");
  const [emergencyPaused, setEmergencyPaused] = useState(false);
  const [unseenCount, setUnseenCount] = useState(0);

  useEffect(() => {
    const t = localStorage.getItem("token");
    if (!t) { router.push("/login"); return; }
    setToken(t);
  }, [router]);

  const fetchUnseenCount = useCallback(async () => {
    if (!token) return;
    try {
      const res = await api.getStats(token);
      setUnseenCount(res.data.unseenChats ?? 0);
    } catch { /* ignore */ }
  }, [token]);

  useEffect(() => {
    if (!token) return;
    fetchUnseenCount();
    const interval = setInterval(fetchUnseenCount, 30000);
    return () => clearInterval(interval);
  }, [token, fetchUnseenCount]);

  const handleSSEEvent = useCallback((type: string, data: any) => {
    if (type === "connection:status") {
      if (data?.whatsapp) setWaStatus(data.whatsapp);
      if (data?.emergencyPause !== undefined) setEmergencyPaused(data.emergencyPause);
    }
    if (type === "chat:new" || type === "message:new" || type === "chat:updated") {
      fetchUnseenCount();
    }
  }, [fetchUnseenCount]);

  useSSE({ token: token || "", onEvent: handleSSEEvent, onConnectionChange: setSseConnected });

  // Polling fallback for connection status
  useEffect(() => {
    if (!token) return;
    const poll = async () => {
      try {
        const res = await api.getWhatsAppQR(token);
        setWaStatus(res.data.state);
      } catch { /* ignore */ }
    };
    poll(); // Initial fetch
    const interval = setInterval(poll, 10000);
    return () => clearInterval(interval);
  }, [token]);

  const logout = () => { localStorage.removeItem("token"); router.push("/login"); };

  const dotColor: Record<string, string> = {
    connected: "bg-emerald-500",
    reconnecting: "bg-amber-500 animate-pulse",
    warming: "bg-amber-500 animate-pulse",
    disconnected: "bg-red-500",
  };

  if (!token) return null;

  return (
    <div className="flex h-screen bg-background">
      <aside className="hidden md:flex w-64 flex-col border-r border-border/50 bg-card/50">
        <div className="p-6 flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-emerald-500 to-emerald-600 flex items-center justify-center shadow-lg shadow-emerald-500/20">
            <Bot className="w-5 h-5 text-white" />
          </div>
          <div><h1 className="font-bold text-sm">WhatsApp AI</h1><p className="text-xs text-muted-foreground">Admin</p></div>
        </div>
        <Separator />
        <nav className="flex-1 p-4 space-y-1">
          {NAV.map((item) => {
            const active = pathname === item.href || (item.href !== "/dashboard" && pathname.startsWith(item.href));
            return (
              <Link key={item.href} href={item.href}>
                <Button variant={active ? "secondary" : "ghost"} className={`w-full justify-start gap-3 ${active ? "bg-emerald-500/10 text-emerald-400" : ""}`}>
                  <item.icon className="w-4 h-4" />{item.label}
                  {item.label === "Chats" && unseenCount > 0 && (
                    <span className="ml-auto inline-flex items-center justify-center min-w-5 h-5 px-1.5 rounded-full bg-emerald-500 text-white text-[10px] font-bold leading-none">
                      {unseenCount > 99 ? "99+" : unseenCount}
                    </span>
                  )}
                </Button>
              </Link>
            );
          })}
        </nav>
        <div className="p-4 space-y-2 text-xs text-muted-foreground">
          {emergencyPaused && <div className="flex items-center gap-2 p-2 rounded-lg bg-red-500/10 text-red-400"><AlertTriangle className="w-3 h-3" />Emergency Pause</div>}
          <div className="flex items-center gap-2"><div className={`w-2 h-2 rounded-full ${dotColor[waStatus] || "bg-red-500"}`} />WA: {waStatus}</div>
          <div className="flex items-center gap-2">{sseConnected ? <Wifi className="w-3 h-3 text-emerald-400" /> : <WifiOff className="w-3 h-3 text-red-400" />}{sseConnected ? "Live" : "Offline"}</div>
          <Separator />
          <Button variant="ghost" size="sm" className="w-full justify-start gap-2" onClick={logout}><LogOut className="w-4 h-4" />Sign Out</Button>
        </div>
      </aside>
      <main className="flex-1 overflow-auto">
        <div className="md:hidden flex items-center justify-between p-4 border-b border-border/50">
          <div className="flex items-center gap-2"><Bot className="w-5 h-5 text-emerald-500" /><span className="font-bold text-sm">WhatsApp AI</span></div>
          <div className="flex items-center gap-2"><div className={`w-2 h-2 rounded-full ${dotColor[waStatus] || "bg-red-500"}`} /><Button variant="ghost" size="sm" onClick={logout}><LogOut className="w-4 h-4" /></Button></div>
        </div>
        <div className="md:hidden flex border-b border-border/50">
          {NAV.map((item) => {
            const active = pathname === item.href || (item.href !== "/dashboard" && pathname.startsWith(item.href));
            return <Link key={item.href} href={item.href} className="flex-1"><Button variant="ghost" className={`w-full rounded-none h-12 relative ${active ? "text-emerald-400 border-b-2 border-emerald-400" : "text-muted-foreground"}`}><item.icon className="w-4 h-4" />{item.label === "Chats" && unseenCount > 0 && <span className="absolute top-1 right-1 min-w-4 h-4 px-1 rounded-full bg-emerald-500 text-white text-[9px] font-bold flex items-center justify-center">{unseenCount > 99 ? "99+" : unseenCount}</span>}</Button></Link>;
          })}
        </div>
        <div className="p-4 md:p-8">{children}</div>
      </main>
    </div>
  );
}
