"use client";

import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Separator } from "@/components/ui/separator";
import {
  MessageSquare, Bot, Users, PauseCircle, AlertTriangle, Clock,
  Zap, Shield, TrendingUp, Activity, PlayCircle, ChevronRight,
  Brain, Coins, BarChart3, Key, RotateCw,
} from "lucide-react";
import { api } from "@/lib/api";
import Link from "next/link";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001";

interface Stats {
  totalChats: number; activeChats24h: number; aiActiveChats: number;
  humanActiveChats: number; pausedChats: number; resolvedChats: number;
  messagesToday: number; avgResponseTimeMs: number; tokenUsageToday: number; costToday: number;
}

interface Metrics {
  tokenUsageByDay: { date: string; totalTokens: number; requestCount: number }[];
  handoffRate: number | string;
  failureRate: number | string;
  totalAiCalls: number;
  handoffCount: number;
  failureCount: number;
}

interface ApiKeyStats {
  activeKeyIndex: number;
  activeKeyLabel: string;
  totalKeys: number;
  exhaustedKeys: number;
  keys: {
    index: number;
    label: string;
    totalRequests: number;
    totalTokens: number;
    failures: number;
    lastUsed: number | null;
    exhausted: boolean;
    exhaustedAt: number | null;
  }[];
}

async function fetchApi(path: string, token: string) {
  const res = await fetch(`${API_URL}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return res.json();
}

export default function DashboardPage() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [keyStats, setKeyStats] = useState<ApiKeyStats | null>(null);
  const [recentAudit, setRecentAudit] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [pausing, setPausing] = useState(false);
  const [isPaused, setIsPaused] = useState(false);

  useEffect(() => {
    const token = localStorage.getItem("token");
    if (!token) return;
    Promise.all([
      api.getStats(token),
      api.getMetrics(token, 7),
      fetchApi("/api/audit-logs?pageSize=5", token),
      api.getSettings(token),
      fetchApi("/api/dashboard/api-keys", token),
    ]).then(([s, m, a, settings, keys]) => {
      if (s.success) setStats(s.data);
      if (m.success) setMetrics(m.data);
      if (a.success) setRecentAudit(a.data);
      if (settings.success) setIsPaused(settings.data.emergencyPauseAll);
      if (keys.success && keys.data) setKeyStats(keys.data);
    }).finally(() => setLoading(false));
  }, []);

  const handleEmergency = async () => {
    const token = localStorage.getItem("token");
    if (!token) return;
    if (isPaused) {
      await api.emergencyResume(token);
      setIsPaused(false);
    } else {
      if (!confirm("⚠️ Pause ALL AI responses?")) return;
      setPausing(true);
      await api.emergencyPause(token);
      setIsPaused(true);
      setPausing(false);
    }
  };

  // Mini bar chart renderer (pure CSS)
  const maxTokens = metrics?.tokenUsageByDay?.length
    ? Math.max(...metrics.tokenUsageByDay.map(d => d.totalTokens), 1)
    : 1;

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Dashboard</h1>
          <p className="text-muted-foreground">Overview of your WhatsApp AI Agent</p>
        </div>
        <Button
          variant={isPaused ? "default" : "destructive"}
          size="sm"
          onClick={handleEmergency}
          disabled={pausing}
          className={`gap-2 ${isPaused ? "bg-emerald-600 hover:bg-emerald-700" : ""}`}
        >
          {isPaused ? <PlayCircle className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
          {isPaused ? "Resume AI" : "Pause All AI"}
        </Button>
      </div>

      {/* Emergency Banner */}
      {isPaused && (
        <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/20 flex items-center gap-3">
          <AlertTriangle className="w-5 h-5 text-red-400 animate-pulse" />
          <div>
            <p className="font-medium text-red-400">Emergency Pause Active</p>
            <p className="text-xs text-red-400/70">All AI responses are paused. Click "Resume AI" to reactivate.</p>
          </div>
        </div>
      )}

      {/* Stats Grid */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {loading ? Array.from({ length: 8 }).map((_, i) => (
          <Card key={i}><CardContent className="p-6"><Skeleton className="h-8 w-20 mb-2" /><Skeleton className="h-4 w-24" /></CardContent></Card>
        )) : stats && [
          { title: "Total Chats", value: stats.totalChats, icon: MessageSquare, color: "text-blue-400", bgColor: "bg-blue-500/10" },
          { title: "Active (24h)", value: stats.activeChats24h, icon: Users, color: "text-emerald-400", bgColor: "bg-emerald-500/10" },
          { title: "AI Active", value: stats.aiActiveChats, icon: Bot, color: "text-green-400", bgColor: "bg-green-500/10" },
          { title: "Human Active", value: stats.humanActiveChats, icon: Shield, color: "text-amber-400", bgColor: "bg-amber-500/10" },
          { title: "Paused", value: stats.pausedChats, icon: PauseCircle, color: "text-orange-400", bgColor: "bg-orange-500/10" },
          { title: "Messages Today", value: stats.messagesToday, icon: Zap, color: "text-purple-400", bgColor: "bg-purple-500/10" },
          { title: "Avg Response", value: `${(stats.avgResponseTimeMs / 1000).toFixed(1)}s`, icon: Clock, color: "text-cyan-400", bgColor: "bg-cyan-500/10" },
          { title: "Tokens Today", value: stats.tokenUsageToday.toLocaleString(), icon: Coins, color: "text-pink-400", bgColor: "bg-pink-500/10" },
        ].map((card) => (
          <Card key={card.title} className="border-border/50 bg-card/50 backdrop-blur-sm hover:bg-card/70 transition-all duration-200 group">
            <CardContent className="p-5">
              <div className={`w-9 h-9 rounded-xl ${card.bgColor} flex items-center justify-center mb-3 group-hover:scale-110 transition-transform`}>
                <card.icon className={`w-4.5 h-4.5 ${card.color}`} />
              </div>
              <div className="text-2xl font-bold tracking-tight">{card.value}</div>
              <p className="text-xs text-muted-foreground mt-0.5">{card.title}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Metrics Row */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {/* Token Usage Chart */}
        <Card className="border-border/50 md:col-span-2">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-emerald-400" />Token Usage (7 days)
            </CardTitle>
          </CardHeader>
          <CardContent>
            {loading || !metrics?.tokenUsageByDay?.length ? (
              <div className="h-32 flex items-center justify-center text-muted-foreground text-sm">No data yet</div>
            ) : (
              <div className="flex items-end gap-1.5 h-32 pt-2">
                {metrics.tokenUsageByDay.map((day, i) => {
                  const height = Math.max((day.totalTokens / maxTokens) * 100, 4);
                  const dateStr = new Date(day.date).toLocaleDateString('en', { weekday: 'short' });
                  return (
                    <div key={i} className="flex-1 flex flex-col items-center gap-1">
                      <span className="text-[10px] text-muted-foreground">{day.totalTokens > 999 ? `${(day.totalTokens / 1000).toFixed(0)}k` : day.totalTokens}</span>
                      <div
                        className="w-full rounded-t-md bg-gradient-to-t from-emerald-600 to-emerald-400 transition-all duration-500 hover:from-emerald-500 hover:to-emerald-300"
                        style={{ height: `${height}%`, minHeight: '4px' }}
                      />
                      <span className="text-[10px] text-muted-foreground">{dateStr}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        {/* AI Health */}
        <Card className="border-border/50">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-2">
              <Activity className="w-4 h-4 text-emerald-400" />AI Health
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {loading || !metrics ? (
              <div className="space-y-3">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-6 w-full" />)}</div>
            ) : (
              <>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted-foreground">Total AI Calls</span>
                  <span className="font-semibold">{metrics.totalAiCalls}</span>
                </div>
                <Separator />
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted-foreground">Handoff Rate</span>
                  <Badge variant="outline" className={
                    Number(metrics.handoffRate) > 30 ? "text-red-400 border-red-500/30" :
                    Number(metrics.handoffRate) > 15 ? "text-amber-400 border-amber-500/30" :
                    "text-emerald-400 border-emerald-500/30"
                  }>{metrics.handoffRate}%</Badge>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted-foreground">Failure Rate</span>
                  <Badge variant="outline" className={
                    Number(metrics.failureRate) > 10 ? "text-red-400 border-red-500/30" :
                    Number(metrics.failureRate) > 5 ? "text-amber-400 border-amber-500/30" :
                    "text-emerald-400 border-emerald-500/30"
                  }>{metrics.failureRate}%</Badge>
                </div>
                <Separator />
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted-foreground">Handoffs</span>
                  <span className="text-sm">{metrics.handoffCount}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted-foreground">Failures</span>
                  <span className="text-sm">{metrics.failureCount}</span>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      {/* API Key Rotation Status */}
      {keyStats && (
        <Card className="border-border/50">
          <CardHeader className="pb-2 flex flex-row items-center justify-between">
            <CardTitle className="text-sm flex items-center gap-2">
              <Key className="w-4 h-4 text-amber-400" />API Key Rotation
            </CardTitle>
            <Badge variant="outline" className="text-xs gap-1">
              <RotateCw className="w-3 h-3" />
              {keyStats.totalKeys - keyStats.exhaustedKeys}/{keyStats.totalKeys} active
            </Badge>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              {keyStats.keys.map((key) => {
                const isActive = key.index === keyStats.activeKeyIndex;
                return (
                  <div
                    key={key.index}
                    className={`flex items-center justify-between py-2 px-3 rounded-lg transition-colors ${
                      isActive
                        ? "bg-emerald-500/10 border border-emerald-500/30"
                        : key.exhausted
                        ? "bg-red-500/10 border border-red-500/20"
                        : "bg-muted/30"
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <div className={`w-2 h-2 rounded-full ${
                        isActive ? "bg-emerald-400 animate-pulse" :
                        key.exhausted ? "bg-red-400" : "bg-muted-foreground/30"
                      }`} />
                      <span className="text-sm font-medium">{key.label}</span>
                      {isActive && (
                        <Badge className="bg-emerald-500/20 text-emerald-400 border-emerald-500/30 text-[10px] px-1.5 py-0">
                          ACTIVE
                        </Badge>
                      )}
                      {key.exhausted && (
                        <Badge className="bg-red-500/20 text-red-400 border-red-500/30 text-[10px] px-1.5 py-0">
                          EXHAUSTED
                        </Badge>
                      )}
                    </div>
                    <div className="flex items-center gap-4 text-xs text-muted-foreground">
                      <span>{key.totalRequests} req</span>
                      <span>{key.totalTokens > 999 ? `${(key.totalTokens / 1000).toFixed(1)}k` : key.totalTokens} tokens</span>
                      {key.failures > 0 && (
                        <span className="text-red-400">{key.failures} fail</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Recent Activity */}
      <Card className="border-border/50">
        <CardHeader className="pb-2 flex flex-row items-center justify-between">
          <CardTitle className="text-sm flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-emerald-400" />Recent Activity
          </CardTitle>
          <Link href="/dashboard/audit">
            <Button variant="ghost" size="sm" className="text-muted-foreground gap-1 text-xs">
              View all<ChevronRight className="w-3 h-3" />
            </Button>
          </Link>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="space-y-3">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
          ) : recentAudit.length === 0 ? (
            <p className="text-sm text-muted-foreground py-6 text-center">No activity yet</p>
          ) : (
            <div className="space-y-2">
              {recentAudit.map((log) => (
                <div key={log.id} className="flex items-center justify-between py-2 px-3 rounded-lg bg-muted/30 hover:bg-muted/50 transition-colors">
                  <div className="flex items-center gap-3">
                    <Badge variant="outline" className="text-[10px]">
                      {log.action.replace(/_/g, ' ')}
                    </Badge>
                    <span className="text-xs text-muted-foreground">
                      by {log.performedBy}
                      {log.chat ? ` · ${log.chat.customerName || log.chat.phoneNumber}` : ''}
                    </span>
                  </div>
                  <span className="text-[10px] text-muted-foreground">
                    {new Date(log.createdAt).toLocaleTimeString()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
