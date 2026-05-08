"use client";

import { useEffect, useState, useCallback } from "react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Clock, Plus, Trash2, CalendarDays, ArrowLeft } from "lucide-react";
import Link from "next/link";

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

interface AvailabilityRule {
  id?: string;
  weekday: number;
  startTime: string;
  endTime: string;
  slotDurationMinutes: number;
  bufferMinutes: number;
  isEnabled: boolean;
  label: string;
}

export default function AvailabilityPage() {
  const [token, setToken] = useState("");
  const [rules, setRules] = useState<AvailabilityRule[]>([]);
  const [exceptionDays, setExceptionDays] = useState<any[]>([]);
  const [blockedSlots, setBlockedSlots] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showAddRule, setShowAddRule] = useState(false);
  const [showBlockSlot, setShowBlockSlot] = useState(false);
  const [showException, setShowException] = useState(false);
  const [newRule, setNewRule] = useState<AvailabilityRule>({
    weekday: 1, startTime: "10:00", endTime: "18:00", slotDurationMinutes: 30, bufferMinutes: 0, isEnabled: true, label: "",
  });
  const [blockForm, setBlockForm] = useState({ date: "", startTime: "", endTime: "", reason: "" });
  const [exceptionForm, setExceptionForm] = useState({
    date: "", isAvailable: false, startTime: "", endTime: "", reason: "",
  });

  useEffect(() => { setToken(localStorage.getItem("token") || ""); }, []);

  const loadData = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const [avail, blocked] = await Promise.all([
        api.getAvailability(token),
        api.getBlockedSlots(token),
      ]);
      setRules(avail.data.rules || []);
      setExceptionDays(avail.data.exceptionDays || []);
      setBlockedSlots(blocked.data || []);
    } catch { /* ignore */ }
    setLoading(false);
  }, [token]);

  useEffect(() => { loadData(); }, [loadData]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await api.updateAvailability(token, rules);
      loadData();
    } catch { /* ignore */ }
    setSaving(false);
  };

  const toggleRule = (index: number) => {
    setRules(r => r.map((rule, i) => i === index ? { ...rule, isEnabled: !rule.isEnabled } : rule));
  };

  const updateRule = (index: number, field: string, value: any) => {
    setRules(r => r.map((rule, i) => i === index ? { ...rule, [field]: value } : rule));
  };

  const deleteRule = async (index: number) => {
    const rule = rules[index];
    if (rule.id) {
      try { await api.deleteAvailabilityRule(token, rule.id); } catch { /* ignore */ }
    }
    setRules(r => r.filter((_, i) => i !== index));
  };

  const addRule = () => {
    setRules(r => [...r, { ...newRule }]);
    setShowAddRule(false);
    setNewRule({ weekday: 1, startTime: "10:00", endTime: "18:00", slotDurationMinutes: 30, bufferMinutes: 0, isEnabled: true, label: "" });
  };

  const handleBlockSlot = async () => {
    try {
      await api.createBlockedSlot(token, {
        startTimeUtc: new Date(`${blockForm.date}T${blockForm.startTime}:00`).toISOString(),
        endTimeUtc: new Date(`${blockForm.date}T${blockForm.endTime}:00`).toISOString(),
        reason: blockForm.reason,
      });
      setShowBlockSlot(false);
      setBlockForm({ date: "", startTime: "", endTime: "", reason: "" });
      loadData();
    } catch { /* ignore */ }
  };

  const handleException = async () => {
    try {
      await api.createExceptionDay(token, {
        date: exceptionForm.date,
        isAvailable: exceptionForm.isAvailable,
        startTime: exceptionForm.isAvailable ? exceptionForm.startTime : null,
        endTime: exceptionForm.isAvailable ? exceptionForm.endTime : null,
        reason: exceptionForm.reason,
      });
      setShowException(false);
      setExceptionForm({ date: "", isAvailable: false, startTime: "", endTime: "", reason: "" });
      loadData();
    } catch { /* ignore */ }
  };

  if (loading) return <div className="text-center py-12 text-muted-foreground">Loading...</div>;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Link href="/dashboard/booking">
            <Button variant="ghost" size="sm"><ArrowLeft className="w-4 h-4" /></Button>
          </Link>
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <Clock className="w-6 h-6 text-emerald-500" />
              Availability
            </h1>
            <p className="text-muted-foreground text-sm mt-1">Configure weekly schedule, blocked slots, and exceptions</p>
          </div>
        </div>
        <div className="flex gap-2">
          <Dialog open={showAddRule} onOpenChange={setShowAddRule}>
            <DialogTrigger
              render={
                <Button variant="outline" size="sm"><Plus className="w-4 h-4 mr-1" />Add Rule</Button>
              }
            />
            <DialogContent>
              <DialogHeader><DialogTitle>Add Availability Rule</DialogTitle></DialogHeader>
              <div className="space-y-3 mt-2">
                <select className="w-full p-2 rounded border bg-background text-sm" value={newRule.weekday} onChange={e => setNewRule(r => ({ ...r, weekday: parseInt(e.target.value) }))}>
                  {WEEKDAYS.map((d, i) => <option key={i} value={i}>{d}</option>)}
                </select>
                <Input placeholder="Label (e.g. Morning Shift)" value={newRule.label} onChange={e => setNewRule(r => ({ ...r, label: e.target.value }))} />
                <div className="flex gap-2">
                  <Input type="time" value={newRule.startTime} onChange={e => setNewRule(r => ({ ...r, startTime: e.target.value }))} />
                  <Input type="time" value={newRule.endTime} onChange={e => setNewRule(r => ({ ...r, endTime: e.target.value }))} />
                </div>
                <div className="flex gap-2">
                  <div className="flex-1">
                    <label className="text-xs text-muted-foreground">Slot Duration (min)</label>
                    <Input type="number" value={newRule.slotDurationMinutes} onChange={e => setNewRule(r => ({ ...r, slotDurationMinutes: parseInt(e.target.value) }))} />
                  </div>
                  <div className="flex-1">
                    <label className="text-xs text-muted-foreground">Buffer (min)</label>
                    <Input type="number" value={newRule.bufferMinutes} onChange={e => setNewRule(r => ({ ...r, bufferMinutes: parseInt(e.target.value) }))} />
                  </div>
                </div>
                <Button className="w-full bg-emerald-600 hover:bg-emerald-700" onClick={addRule}>Add</Button>
              </div>
            </DialogContent>
          </Dialog>
          <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700" onClick={handleSave} disabled={saving}>
            {saving ? "Saving..." : "Save Changes"}
          </Button>
        </div>
      </div>

      {/* Weekly Rules */}
      <Card className="p-0 bg-card/50 border-border/50 overflow-hidden">
        <div className="p-4 border-b border-border/50">
          <h2 className="font-semibold flex items-center gap-2"><CalendarDays className="w-4 h-4 text-emerald-400" />Weekly Schedule</h2>
        </div>
        <div className="divide-y divide-border/30">
          {WEEKDAYS.map((dayName, dayIdx) => {
            const dayRules = rules.filter(r => r.weekday === dayIdx);
            return (
              <div key={dayIdx} className="p-4">
                <div className="flex items-center justify-between mb-2">
                  <span className="font-medium text-sm">{dayName}</span>
                  {dayRules.length === 0 && <span className="text-xs text-muted-foreground">No rules</span>}
                </div>
                {dayRules.map((rule, ruleIdx) => {
                  const globalIdx = rules.indexOf(rule);
                  return (
                    <div key={ruleIdx} className="flex items-center gap-3 mb-2 ml-2">
                      <Switch checked={rule.isEnabled} onCheckedChange={() => toggleRule(globalIdx)} />
                      <Input type="time" className="w-28" value={rule.startTime} onChange={e => updateRule(globalIdx, "startTime", e.target.value)} />
                      <span className="text-xs text-muted-foreground">to</span>
                      <Input type="time" className="w-28" value={rule.endTime} onChange={e => updateRule(globalIdx, "endTime", e.target.value)} />
                      <Input type="number" className="w-16" value={rule.slotDurationMinutes} onChange={e => updateRule(globalIdx, "slotDurationMinutes", parseInt(e.target.value))} />
                      <span className="text-xs text-muted-foreground">min</span>
                      {rule.label && <Badge variant="outline" className="text-xs">{rule.label}</Badge>}
                      <Button variant="ghost" size="sm" className="text-red-400" onClick={() => deleteRule(globalIdx)}><Trash2 className="w-3 h-3" /></Button>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </Card>

      {/* Blocked Slots & Exceptions */}
      <div className="grid md:grid-cols-2 gap-4">
        <Card className="p-4 bg-card/50 border-border/50">
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-semibold text-sm">Blocked Slots</h2>
            <Dialog open={showBlockSlot} onOpenChange={setShowBlockSlot}>
              <DialogTrigger
                render={
                  <Button variant="outline" size="sm"><Plus className="w-3 h-3 mr-1" />Block</Button>
                }
              />
              <DialogContent>
                <DialogHeader><DialogTitle>Block Time Slot</DialogTitle></DialogHeader>
                <div className="space-y-3 mt-2">
                  <Input type="date" value={blockForm.date} onChange={e => setBlockForm(f => ({ ...f, date: e.target.value }))} />
                  <div className="flex gap-2">
                    <Input type="time" value={blockForm.startTime} onChange={e => setBlockForm(f => ({ ...f, startTime: e.target.value }))} />
                    <Input type="time" value={blockForm.endTime} onChange={e => setBlockForm(f => ({ ...f, endTime: e.target.value }))} />
                  </div>
                  <Input placeholder="Reason (optional)" value={blockForm.reason} onChange={e => setBlockForm(f => ({ ...f, reason: e.target.value }))} />
                  <Button className="w-full" onClick={handleBlockSlot}>Block Slot</Button>
                </div>
              </DialogContent>
            </Dialog>
          </div>
          {blockedSlots.length === 0 ? (
            <p className="text-xs text-muted-foreground">No blocked slots</p>
          ) : (
            <div className="space-y-2">
              {blockedSlots.map(b => (
                <div key={b.id} className="flex items-center justify-between p-2 rounded bg-red-500/5 border border-red-500/10">
                  <div className="text-xs">
                    <span>{new Date(b.startTimeUtc).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" })}</span>
                    <span className="mx-1">·</span>
                    <span>{new Date(b.startTimeUtc).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })}</span>
                    <span className="mx-1">—</span>
                    <span>{new Date(b.endTimeUtc).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })}</span>
                    {b.reason && <span className="text-muted-foreground ml-2">({b.reason})</span>}
                  </div>
                  <Button variant="ghost" size="sm" className="text-red-400 h-6 w-6 p-0" onClick={async () => { await api.deleteBlockedSlot(token, b.id); loadData(); }}>
                    <Trash2 className="w-3 h-3" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card className="p-4 bg-card/50 border-border/50">
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-semibold text-sm">Exception Days</h2>
            <Dialog open={showException} onOpenChange={setShowException}>
              <DialogTrigger
                render={
                  <Button variant="outline" size="sm"><Plus className="w-3 h-3 mr-1" />Add</Button>
                }
              />
              <DialogContent>
                <DialogHeader><DialogTitle>Add Exception Day</DialogTitle></DialogHeader>
                <div className="space-y-3 mt-2">
                  <Input type="date" value={exceptionForm.date} onChange={e => setExceptionForm(f => ({ ...f, date: e.target.value }))} />
                  <div className="flex items-center gap-2">
                    <Switch checked={exceptionForm.isAvailable} onCheckedChange={v => setExceptionForm(f => ({ ...f, isAvailable: v }))} />
                    <span className="text-sm">{exceptionForm.isAvailable ? "Custom Hours" : "Closed"}</span>
                  </div>
                  {exceptionForm.isAvailable && (
                    <div className="flex gap-2">
                      <Input type="time" value={exceptionForm.startTime} onChange={e => setExceptionForm(f => ({ ...f, startTime: e.target.value }))} />
                      <Input type="time" value={exceptionForm.endTime} onChange={e => setExceptionForm(f => ({ ...f, endTime: e.target.value }))} />
                    </div>
                  )}
                  <Input placeholder="Reason (e.g. Diwali)" value={exceptionForm.reason} onChange={e => setExceptionForm(f => ({ ...f, reason: e.target.value }))} />
                  <Button className="w-full" onClick={handleException}>Save</Button>
                </div>
              </DialogContent>
            </Dialog>
          </div>
          {exceptionDays.length === 0 ? (
            <p className="text-xs text-muted-foreground">No exception days</p>
          ) : (
            <div className="space-y-2">
              {exceptionDays.map((e: any) => (
                <div key={e.id} className="flex items-center justify-between p-2 rounded bg-amber-500/5 border border-amber-500/10">
                  <div className="text-xs">
                    <span>{new Date(e.date).toLocaleDateString("en-IN")}</span>
                    <Badge variant="outline" className={`ml-2 text-xs ${e.isAvailable ? "text-emerald-400" : "text-red-400"}`}>
                      {e.isAvailable ? "Custom" : "Closed"}
                    </Badge>
                    {e.reason && <span className="text-muted-foreground ml-2">{e.reason}</span>}
                  </div>
                  <Button variant="ghost" size="sm" className="text-red-400 h-6 w-6 p-0" onClick={async () => { await api.deleteExceptionDay(token, e.id); loadData(); }}>
                    <Trash2 className="w-3 h-3" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
