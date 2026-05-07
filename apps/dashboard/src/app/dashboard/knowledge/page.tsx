"use client";

import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Plus, Search, Edit2, Trash2, BookOpen, Tag, Loader2, Save } from "lucide-react";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001";

interface KnowledgeEntry {
  id: string; category: string; question: string; answer: string;
  keywords: string[]; priority: number; enabled: boolean; version: number;
}

async function fetchApi(path: string, token: string, options?: RequestInit) {
  const res = await fetch(`${API_URL}${path}`, {
    ...options,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(options?.headers || {}) },
  });
  return res.json();
}

export default function KnowledgePage() {
  const [entries, setEntries] = useState<KnowledgeEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [categories, setCategories] = useState<{ category: string; count: number }[]>([]);
  const [editEntry, setEditEntry] = useState<KnowledgeEntry | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);

  // Form state
  const [form, setForm] = useState({ category: "", question: "", answer: "", keywords: "", priority: 5 });

  const loadData = async () => {
    const token = localStorage.getItem("token");
    if (!token) return;
    const params = new URLSearchParams();
    if (categoryFilter) params.set("category", categoryFilter);

    const [entriesRes, catsRes] = await Promise.all([
      fetchApi(`/api/knowledge?${params}`, token),
      fetchApi("/api/knowledge/categories", token),
    ]);

    if (entriesRes.success) setEntries(entriesRes.data);
    if (catsRes.success) setCategories(catsRes.data);
    setLoading(false);
  };

  useEffect(() => { loadData(); }, [categoryFilter]);

  const filteredEntries = search
    ? entries.filter((e) =>
        e.question.toLowerCase().includes(search.toLowerCase()) ||
        e.answer.toLowerCase().includes(search.toLowerCase()) ||
        e.keywords.some((k) => k.includes(search.toLowerCase()))
      )
    : entries;

  const openNew = () => {
    setIsNew(true);
    setEditEntry(null);
    setForm({ category: "", question: "", answer: "", keywords: "", priority: 5 });
    setDialogOpen(true);
  };

  const openEdit = (entry: KnowledgeEntry) => {
    setIsNew(false);
    setEditEntry(entry);
    setForm({
      category: entry.category,
      question: entry.question,
      answer: entry.answer,
      keywords: entry.keywords.join(", "),
      priority: entry.priority,
    });
    setDialogOpen(true);
  };

  const handleSave = async () => {
    const token = localStorage.getItem("token");
    if (!token) return;
    setSaving(true);

    const body = {
      ...form,
      keywords: form.keywords.split(",").map((k) => k.trim()).filter(Boolean),
    };

    if (isNew) {
      await fetchApi("/api/knowledge", token, { method: "POST", body: JSON.stringify(body) });
    } else if (editEntry) {
      await fetchApi(`/api/knowledge/${editEntry.id}`, token, { method: "PUT", body: JSON.stringify(body) });
    }

    setSaving(false);
    setDialogOpen(false);
    loadData();
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Delete this knowledge entry?")) return;
    const token = localStorage.getItem("token");
    if (!token) return;
    await fetchApi(`/api/knowledge/${id}`, token, { method: "DELETE" });
    loadData();
  };

  const toggleEnabled = async (entry: KnowledgeEntry) => {
    const token = localStorage.getItem("token");
    if (!token) return;
    await fetchApi(`/api/knowledge/${entry.id}`, token, {
      method: "PUT", body: JSON.stringify({ enabled: !entry.enabled }),
    });
    loadData();
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2"><BookOpen className="w-6 h-6 text-emerald-400" />Knowledge Base</h1>
          <p className="text-muted-foreground">{entries.length} entries across {categories.length} categories</p>
        </div>
        <Button onClick={openNew} className="bg-emerald-600 hover:bg-emerald-700 gap-2"><Plus className="w-4 h-4" />Add Entry</Button>
      </div>

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input placeholder="Search entries..." className="pl-10" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="flex gap-2 flex-wrap">
          <Button size="sm" variant={categoryFilter === "" ? "secondary" : "outline"} onClick={() => setCategoryFilter("")} className={categoryFilter === "" ? "bg-emerald-500/10 text-emerald-400" : ""}>All</Button>
          {categories.map((c) => (
            <Button key={c.category} size="sm" variant={categoryFilter === c.category ? "secondary" : "outline"} onClick={() => setCategoryFilter(c.category)} className={categoryFilter === c.category ? "bg-emerald-500/10 text-emerald-400" : ""}>
              {c.category} <Badge className="ml-1 text-[10px] h-4 bg-muted text-muted-foreground">{c.count}</Badge>
            </Button>
          ))}
        </div>
      </div>

      {/* Entries */}
      <div className="space-y-3">
        {loading ? Array.from({ length: 4 }).map((_, i) => (
          <Card key={i}><CardContent className="p-4"><Skeleton className="h-4 w-48 mb-2" /><Skeleton className="h-3 w-full" /></CardContent></Card>
        )) : filteredEntries.length === 0 ? (
          <Card className="p-12 text-center text-muted-foreground">No knowledge entries found</Card>
        ) : filteredEntries.map((entry) => (
          <Card key={entry.id} className={`border-border/50 ${!entry.enabled ? "opacity-50" : ""}`}>
            <CardContent className="p-4">
              <div className="flex items-start gap-4">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-1">
                    <Badge variant="outline" className="text-xs capitalize">{entry.category}</Badge>
                    <Badge className="text-[10px] bg-muted text-muted-foreground">v{entry.version}</Badge>
                    {entry.priority >= 9 && <Badge className="text-[10px] bg-amber-500/20 text-amber-400">High Priority</Badge>}
                  </div>
                  <p className="font-medium text-sm">{entry.question}</p>
                  <p className="text-xs text-muted-foreground mt-1 line-clamp-2">{entry.answer}</p>
                  <div className="flex flex-wrap gap-1 mt-2">
                    {entry.keywords.slice(0, 6).map((k) => (
                      <span key={k} className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground">{k}</span>
                    ))}
                    {entry.keywords.length > 6 && <span className="text-[10px] text-muted-foreground">+{entry.keywords.length - 6} more</span>}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Switch checked={entry.enabled} onCheckedChange={() => toggleEnabled(entry)} />
                  <Button variant="ghost" size="sm" onClick={() => openEdit(entry)}><Edit2 className="w-3.5 h-3.5" /></Button>
                  <Button variant="ghost" size="sm" className="text-destructive" onClick={() => handleDelete(entry.id)}><Trash2 className="w-3.5 h-3.5" /></Button>
                </div>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Create/Edit Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>{isNew ? "Add Knowledge Entry" : "Edit Knowledge Entry"}</DialogTitle></DialogHeader>
          <div className="space-y-4 mt-2">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2"><Label>Category</Label><Input value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} placeholder="e.g. service, pricing" /></div>
              <div className="space-y-2"><Label>Priority (0-100)</Label><Input type="number" value={form.priority} onChange={(e) => setForm({ ...form, priority: parseInt(e.target.value) || 0 })} /></div>
            </div>
            <div className="space-y-2"><Label>Question</Label><Input value={form.question} onChange={(e) => setForm({ ...form, question: e.target.value })} placeholder="What the customer might ask" /></div>
            <div className="space-y-2"><Label>Answer</Label><Textarea value={form.answer} onChange={(e) => setForm({ ...form, answer: e.target.value })} placeholder="The answer to provide" rows={4} /></div>
            <div className="space-y-2"><Label>Keywords (comma separated)</Label><Input value={form.keywords} onChange={(e) => setForm({ ...form, keywords: e.target.value })} placeholder="yoga, classes, hatha, join" /></div>
            <Button onClick={handleSave} disabled={saving || !form.question || !form.answer || !form.category} className="w-full bg-emerald-600 hover:bg-emerald-700 gap-2">
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}{isNew ? "Create" : "Update"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
