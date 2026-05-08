"use client";

import { useEffect, useState, useCallback } from "react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Settings, ArrowLeft, Calendar, CheckCircle, XCircle } from "lucide-react";
import Link from "next/link";

export default function BookingSettingsPage() {
  const [token, setToken] = useState("");
  const [settings, setSettings] = useState<any>(null);
  const [calendarStatus, setCalendarStatus] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => { setToken(localStorage.getItem("token") || ""); }, []);

  const loadData = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const [settingsRes, calRes] = await Promise.all([
        api.getBookingSettings(token),
        api.getCalendarStatus(token),
      ]);
      setSettings(settingsRes.data);
      setCalendarStatus(calRes.data);
    } catch { /* ignore */ }
    setLoading(false);
  }, [token]);

  useEffect(() => { loadData(); }, [loadData]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await api.updateBookingSettings(token, settings);
    } catch { /* ignore */ }
    setSaving(false);
  };

  if (loading) return <div className="text-center py-12 text-muted-foreground">Loading...</div>;
  if (!settings) return <div className="text-center py-12 text-muted-foreground">Failed to load settings</div>;

  return (
    <div className="space-y-6 max-w-2xl">
      <div className="flex items-center gap-3">
        <Link href="/dashboard/booking">
          <Button variant="ghost" size="sm"><ArrowLeft className="w-4 h-4" /></Button>
        </Link>
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Settings className="w-6 h-6 text-emerald-500" />
            Booking Settings
          </h1>
          <p className="text-muted-foreground text-sm mt-1">Configure booking behavior, limits, and integrations</p>
        </div>
      </div>

      {/* General */}
      <Card className="p-5 bg-card/50 border-border/50 space-y-4">
        <h2 className="font-semibold text-sm">General</h2>
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div><p className="text-sm">Booking Enabled</p><p className="text-xs text-muted-foreground">Accept new appointments</p></div>
            <Switch checked={settings.bookingEnabled} onCheckedChange={v => setSettings((s: any) => ({ ...s, bookingEnabled: v }))} />
          </div>
          <div className="flex items-center justify-between">
            <div><p className="text-sm">AI Booking</p><p className="text-xs text-muted-foreground">Allow customers to book via WhatsApp AI</p></div>
            <Switch checked={settings.aiBookingEnabled} onCheckedChange={v => setSettings((s: any) => ({ ...s, aiBookingEnabled: v }))} />
          </div>
          <div className="flex items-center justify-between">
            <div><p className="text-sm">Require Approval</p><p className="text-xs text-muted-foreground">New bookings need admin confirmation</p></div>
            <Switch checked={settings.requireApproval} onCheckedChange={v => setSettings((s: any) => ({ ...s, requireApproval: v }))} />
          </div>
        </div>
      </Card>

      {/* Limits */}
      <Card className="p-5 bg-card/50 border-border/50 space-y-4">
        <h2 className="font-semibold text-sm">Limits & Protection</h2>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="text-xs text-muted-foreground">Max Days Ahead</label>
            <Input type="number" value={settings.maxDaysAhead} onChange={e => setSettings((s: any) => ({ ...s, maxDaysAhead: parseInt(e.target.value) }))} />
          </div>
          <div>
            <label className="text-xs text-muted-foreground">Min Notice (minutes)</label>
            <Input type="number" value={settings.minNoticeMinutes} onChange={e => setSettings((s: any) => ({ ...s, minNoticeMinutes: parseInt(e.target.value) }))} />
          </div>
          <div>
            <label className="text-xs text-muted-foreground">Max Active per User</label>
            <Input type="number" value={settings.maxActivePerUser} onChange={e => setSettings((s: any) => ({ ...s, maxActivePerUser: parseInt(e.target.value) }))} />
          </div>
          <div>
            <label className="text-xs text-muted-foreground">Cooldown (minutes)</label>
            <Input type="number" value={settings.cooldownMinutes} onChange={e => setSettings((s: any) => ({ ...s, cooldownMinutes: parseInt(e.target.value) }))} />
          </div>
          <div>
            <label className="text-xs text-muted-foreground">Slot Hold (minutes)</label>
            <Input type="number" value={settings.slotReservationMinutes} onChange={e => setSettings((s: any) => ({ ...s, slotReservationMinutes: parseInt(e.target.value) }))} />
          </div>
        </div>
      </Card>

      {/* Timezone & Reminders */}
      <Card className="p-5 bg-card/50 border-border/50 space-y-4">
        <h2 className="font-semibold text-sm">Timezone & Reminders</h2>
        <div className="grid grid-cols-2 gap-4">
          <div className="col-span-2">
            <label className="text-xs text-muted-foreground">Business Timezone</label>
            <Input value={settings.businessTimezone} onChange={e => setSettings((s: any) => ({ ...s, businessTimezone: e.target.value }))} />
          </div>
          <div>
            <label className="text-xs text-muted-foreground">Reminder Delivery Start</label>
            <Input type="time" value={settings.reminderDeliveryStart} onChange={e => setSettings((s: any) => ({ ...s, reminderDeliveryStart: e.target.value }))} />
          </div>
          <div>
            <label className="text-xs text-muted-foreground">Reminder Delivery End</label>
            <Input type="time" value={settings.reminderDeliveryEnd} onChange={e => setSettings((s: any) => ({ ...s, reminderDeliveryEnd: e.target.value }))} />
          </div>
          <div className="col-span-2">
            <label className="text-xs text-muted-foreground">Admin WhatsApp Number</label>
            <Input placeholder="919876543210" value={settings.adminWhatsappNumber || ""} onChange={e => setSettings((s: any) => ({ ...s, adminWhatsappNumber: e.target.value }))} />
          </div>
        </div>
      </Card>

      {/* Google Calendar (Service Account) */}
      <Card className="p-5 bg-card/50 border-border/50 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold text-sm flex items-center gap-2"><Calendar className="w-4 h-4 text-emerald-400" />Google Calendar</h2>
          <Badge variant="outline" className={calendarStatus?.isConnected ? "text-emerald-400 border-emerald-500/30" : "text-red-400 border-red-500/30"}>
            {calendarStatus?.isConnected ? "Connected" : calendarStatus?.isConfigured ? "Auth Failed" : "Not Configured"}
          </Badge>
        </div>
        <div className="space-y-2 text-xs">
          <div className="flex items-center gap-2">
            {calendarStatus?.isConfigured ? <CheckCircle className="w-3.5 h-3.5 text-emerald-400" /> : <XCircle className="w-3.5 h-3.5 text-red-400" />}
            <span className="text-muted-foreground">Service Account:</span>
            <span className="font-mono">{calendarStatus?.serviceAccountEmail || "Not set"}</span>
          </div>
          <div className="flex items-center gap-2">
            {calendarStatus?.calendarId ? <CheckCircle className="w-3.5 h-3.5 text-emerald-400" /> : <XCircle className="w-3.5 h-3.5 text-red-400" />}
            <span className="text-muted-foreground">Calendar ID:</span>
            <span className="font-mono truncate max-w-[300px]">{calendarStatus?.calendarId || "Not set"}</span>
          </div>
          {!calendarStatus?.isConfigured && (
            <p className="text-muted-foreground mt-2">
              Set <code className="bg-muted px-1 rounded">GOOGLE_SERVICE_ACCOUNT_EMAIL</code>, <code className="bg-muted px-1 rounded">GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY</code>, and <code className="bg-muted px-1 rounded">GOOGLE_CALENDAR_ID</code> in <code className="bg-muted px-1 rounded">.env</code>
            </p>
          )}
        </div>
      </Card>

      <Button className="w-full bg-emerald-600 hover:bg-emerald-700" onClick={handleSave} disabled={saving}>
        {saving ? "Saving..." : "Save Settings"}
      </Button>
    </div>
  );
}
