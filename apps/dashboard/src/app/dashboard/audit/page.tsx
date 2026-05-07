"use client";

import { useEffect, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollText, ChevronLeft, ChevronRight } from "lucide-react";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001";

const ACTION_COLORS: Record<string, string> = {
  EMERGENCY_PAUSE: "bg-red-500/10 text-red-400",
  EMERGENCY_RESUME: "bg-emerald-500/10 text-emerald-400",
  CHAT_STATUS_CHANGED: "bg-blue-500/10 text-blue-400",
  TAKEOVER_ACTIVATED: "bg-amber-500/10 text-amber-400",
  MANUAL_REPLY: "bg-purple-500/10 text-purple-400",
  CONTEXT_CLEARED: "bg-zinc-500/10 text-zinc-400",
  KNOWLEDGE_CREATED: "bg-emerald-500/10 text-emerald-400",
  KNOWLEDGE_UPDATED: "bg-blue-500/10 text-blue-400",
  KNOWLEDGE_DELETED: "bg-red-500/10 text-red-400",
  SETTINGS_UPDATED: "bg-cyan-500/10 text-cyan-400",
};

async function fetchApi(path: string, token: string) {
  const res = await fetch(`${API_URL}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return res.json();
}

export default function AuditLogsPage() {
  const [logs, setLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [actionFilter, setActionFilter] = useState("");
  const [actions, setActions] = useState<{ action: string; count: number }[]>([]);

  const loadData = async () => {
    const token = localStorage.getItem("token");
    if (!token) return;
    setLoading(true);

    const params = new URLSearchParams({ page: String(page), pageSize: "20" });
    if (actionFilter) params.set("action", actionFilter);

    const [logsRes, actionsRes] = await Promise.all([
      fetchApi(`/api/audit-logs?${params}`, token),
      fetchApi("/api/audit-logs/actions", token),
    ]);

    if (logsRes.success) { setLogs(logsRes.data); setTotalPages(logsRes.totalPages); }
    if (actionsRes.success) setActions(actionsRes.data);
    setLoading(false);
  };

  useEffect(() => { loadData(); }, [page, actionFilter]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2"><ScrollText className="w-6 h-6 text-emerald-400" />Audit Logs</h1>
        <p className="text-muted-foreground">Track all admin actions and system events</p>
      </div>

      {/* Action filters */}
      <div className="flex gap-2 flex-wrap">
        <Button size="sm" variant={actionFilter === "" ? "secondary" : "outline"} onClick={() => { setActionFilter(""); setPage(1); }} className={actionFilter === "" ? "bg-emerald-500/10 text-emerald-400" : ""}>All</Button>
        {actions.map((a) => (
          <Button key={a.action} size="sm" variant={actionFilter === a.action ? "secondary" : "outline"} onClick={() => { setActionFilter(a.action); setPage(1); }} className={actionFilter === a.action ? "bg-emerald-500/10 text-emerald-400" : ""}>
            {a.action.replace(/_/g, " ").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase())}
            <Badge className="ml-1 text-[10px] h-4 bg-muted text-muted-foreground">{a.count}</Badge>
          </Button>
        ))}
      </div>

      {/* Logs */}
      <div className="space-y-2">
        {loading ? Array.from({ length: 5 }).map((_, i) => (
          <Card key={i}><CardContent className="p-4"><Skeleton className="h-4 w-48 mb-2" /><Skeleton className="h-3 w-64" /></CardContent></Card>
        )) : logs.length === 0 ? (
          <Card className="p-12 text-center text-muted-foreground">No audit logs found</Card>
        ) : logs.map((log) => (
          <Card key={log.id} className="border-border/50">
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <Badge variant="outline" className={`text-xs ${ACTION_COLORS[log.action] || "bg-muted text-muted-foreground"}`}>
                    {log.action.replace(/_/g, " ")}
                  </Badge>
                  <span className="text-sm text-muted-foreground">by {log.performedBy}</span>
                  {log.chat && (
                    <span className="text-xs text-muted-foreground">
                      · {log.chat.customerName || log.chat.phoneNumber}
                    </span>
                  )}
                </div>
                <span className="text-xs text-muted-foreground">
                  {new Date(log.createdAt).toLocaleString()}
                </span>
              </div>
              {log.details && Object.keys(log.details).length > 0 && (
                <pre className="text-xs text-muted-foreground mt-2 bg-muted/50 p-2 rounded overflow-x-auto">
                  {JSON.stringify(log.details, null, 2)}
                </pre>
              )}
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-4">
          <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft className="w-4 h-4" /></Button>
          <span className="text-sm text-muted-foreground">{page} / {totalPages}</span>
          <Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => setPage(page + 1)}><ChevronRight className="w-4 h-4" /></Button>
        </div>
      )}
    </div>
  );
}
