"use client";

import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Save, Loader2, Flag } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { api } from "@/lib/api";

export default function SettingsPage() {
  const [settings, setSettings] = useState<any>(null);
  const [profile, setProfile] = useState<any>(null);
  const [flags, setFlags] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001";

  const loadData = async () => {
    const token = localStorage.getItem("token");
    if (!token) return;
    const [s, p, f] = await Promise.all([
      api.getSettings(token),
      api.getBusinessProfile(token),
      fetch(`${API_URL}/api/feature-flags`, { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json()).catch(() => ({ success: false })),
    ]);
    if (s.success) setSettings(s.data);
    if (p.success) setProfile(p.data);
    if (f.success) setFlags(f.data);
    setLoading(false);
  };

  useEffect(() => { loadData(); }, []);

  const saveSettings = async () => {
    const token = localStorage.getItem("token");
    if (!token) return;
    setSaving(true);
    try {
      await api.updateSettings(token, settings);
      if (profile) await api.updateBusinessProfile(token, profile);
      alert("Settings saved!");
    } finally { setSaving(false); }
  };

  const update = (key: string, value: any) => setSettings((prev: any) => ({ ...prev, [key]: value }));
  const updateProfile = (key: string, value: any) => setProfile((prev: any) => ({ ...prev, [key]: value }));

  if (loading) return <div className="space-y-4">{Array.from({length: 4}).map((_,i) => <Skeleton key={i} className="h-32 w-full" />)}</div>;

  return (
    <div className="space-y-6 max-w-3xl">
      <div className="flex items-center justify-between">
        <div><h1 className="text-2xl font-bold">Settings</h1><p className="text-muted-foreground">Configure your AI agent</p></div>
        <Button onClick={saveSettings} disabled={saving} className="bg-emerald-600 hover:bg-emerald-700 gap-2">
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}Save
        </Button>
      </div>

      {/* AI Controls */}
      <Card className="border-border/50">
        <CardHeader><CardTitle className="text-sm">AI Controls</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between">
            <Label>AI Globally Enabled</Label>
            <Switch checked={settings?.aiGloballyEnabled} onCheckedChange={(v) => update("aiGloballyEnabled", v)} />
          </div>
          <div className="flex items-center justify-between">
            <Label>Auto Handoff Detection</Label>
            <Switch checked={settings?.autoHandoffEnabled} onCheckedChange={(v) => update("autoHandoffEnabled", v)} />
          </div>
          <div className="flex items-center justify-between">
            <Label>Shadow Mode (Draft Approval)</Label>
            <Switch checked={settings?.shadowModeEnabled} onCheckedChange={(v) => update("shadowModeEnabled", v)} />
          </div>
          <div className="space-y-2">
            <Label>AI Model</Label>
            <Input value={settings?.aiModel || ""} onChange={(e) => update("aiModel", e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>AI Timeout (ms)</Label>
            <Input type="number" value={settings?.aiTimeoutMs || 30000} onChange={(e) => update("aiTimeoutMs", parseInt(e.target.value))} />
          </div>
          <div className="space-y-2">
            <Label>Confidence Threshold (0-1)</Label>
            <Input type="number" step="0.1" min="0" max="1" value={settings?.aiConfidenceThreshold || 0.7} onChange={(e) => update("aiConfidenceThreshold", parseFloat(e.target.value))} />
          </div>
          <div className="space-y-2">
            <Label>Max Response Length</Label>
            <Input type="number" value={settings?.aiResponseMaxLength || 500} onChange={(e) => update("aiResponseMaxLength", parseInt(e.target.value))} />
          </div>
        </CardContent>
      </Card>

      {/* System Prompt */}
      <Card className="border-border/50">
        <CardHeader><CardTitle className="text-sm">System Prompt</CardTitle></CardHeader>
        <CardContent>
          <Textarea value={settings?.systemPrompt || ""} onChange={(e) => update("systemPrompt", e.target.value)} rows={6} className="font-mono text-sm" />
          <p className="text-xs text-muted-foreground mt-2">{(settings?.systemPrompt || "").length} characters</p>
        </CardContent>
      </Card>

      {/* Delays & Timing */}
      <Card className="border-border/50">
        <CardHeader><CardTitle className="text-sm">Delays & Timing</CardTitle></CardHeader>
        <CardContent className="grid grid-cols-2 gap-4">
          <div className="space-y-2"><Label>Typing Min (ms)</Label><Input type="number" value={settings?.typingDelayMin || 1500} onChange={(e) => update("typingDelayMin", parseInt(e.target.value))} /></div>
          <div className="space-y-2"><Label>Typing Max (ms)</Label><Input type="number" value={settings?.typingDelayMax || 5000} onChange={(e) => update("typingDelayMax", parseInt(e.target.value))} /></div>
          <div className="space-y-2"><Label>Variance (ms)</Label><Input type="number" value={settings?.typingDelayVariance || 500} onChange={(e) => update("typingDelayVariance", parseInt(e.target.value))} /></div>
          <div className="space-y-2"><Label>Cooldown (ms)</Label><Input type="number" value={settings?.cooldownMs || 3000} onChange={(e) => update("cooldownMs", parseInt(e.target.value))} /></div>
          <div className="space-y-2"><Label>Batch Window (ms)</Label><Input type="number" value={settings?.batchWindowMs || 4000} onChange={(e) => update("batchWindowMs", parseInt(e.target.value))} /></div>
          <div className="space-y-2"><Label>Warmup Delay (ms)</Label><Input type="number" value={settings?.warmupDelayMs || 10000} onChange={(e) => update("warmupDelayMs", parseInt(e.target.value))} /></div>
        </CardContent>
      </Card>

      {/* Quiet Hours */}
      <Card className="border-border/50">
        <CardHeader><CardTitle className="text-sm">Quiet Hours</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between">
            <Label>Enable Quiet Hours</Label>
            <Switch checked={settings?.quietHoursEnabled} onCheckedChange={(v) => update("quietHoursEnabled", v)} />
          </div>
          {settings?.quietHoursEnabled && (
            <div className="grid grid-cols-3 gap-4">
              <div className="space-y-2"><Label>Start</Label><Input value={settings?.quietHoursStart || "22:00"} onChange={(e) => update("quietHoursStart", e.target.value)} /></div>
              <div className="space-y-2"><Label>End</Label><Input value={settings?.quietHoursEnd || "08:00"} onChange={(e) => update("quietHoursEnd", e.target.value)} /></div>
              <div className="space-y-2"><Label>Timezone</Label><Input value={settings?.quietHoursTimezone || "Asia/Kolkata"} onChange={(e) => update("quietHoursTimezone", e.target.value)} /></div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Business Profile */}
      {profile && (
        <Card className="border-border/50">
          <CardHeader><CardTitle className="text-sm">Business Profile</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2"><Label>Business Name</Label><Input value={profile.businessName || ""} onChange={(e) => updateProfile("businessName", e.target.value)} /></div>
            <div className="space-y-2"><Label>Tone</Label><Input value={profile.tone || ""} onChange={(e) => updateProfile("tone", e.target.value)} /></div>
            <div className="space-y-2"><Label>Support Contact</Label><Input value={profile.supportContact || ""} onChange={(e) => updateProfile("supportContact", e.target.value)} /></div>
            <div className="space-y-2"><Label>Escalation Message</Label><Textarea value={profile.escalationMessage || ""} onChange={(e) => updateProfile("escalationMessage", e.target.value)} rows={2} /></div>
          </CardContent>
        </Card>
      )}

      {/* Budget */}
      <Card className="border-border/50">
        <CardHeader><CardTitle className="text-sm">Budget Controls</CardTitle></CardHeader>
        <CardContent className="grid grid-cols-2 gap-4">
          <div className="space-y-2"><Label>Daily Token Budget (0=unlimited)</Label><Input type="number" value={settings?.dailyTokenBudget || 0} onChange={(e) => update("dailyTokenBudget", parseInt(e.target.value))} /></div>
          <div className="space-y-2"><Label>Daily Cost Budget (cents, 0=unlimited)</Label><Input type="number" value={settings?.dailyCostBudgetCents || 0} onChange={(e) => update("dailyCostBudgetCents", parseInt(e.target.value))} /></div>
          <div className="space-y-2"><Label>Retention Days</Label><Input type="number" value={settings?.messageRetentionDays || 90} onChange={(e) => update("messageRetentionDays", parseInt(e.target.value))} /></div>
          <div className="space-y-2"><Label>Stale Reset (hours)</Label><Input type="number" value={settings?.staleResetHours || 24} onChange={(e) => update("staleResetHours", parseInt(e.target.value))} /></div>
        </CardContent>
      </Card>

      {/* Feature Flags */}
      {flags.length > 0 && (
        <Card className="border-border/50">
          <CardHeader><CardTitle className="text-sm flex items-center gap-2"><Flag className="w-4 h-4 text-emerald-400" />Feature Flags</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {flags.map((flag: any) => (
              <div key={flag.key} className="flex items-center justify-between py-2">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium">{flag.key.replace(/_/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase())}</span>
                    <Badge variant="outline" className="text-[10px]">{flag.key}</Badge>
                  </div>
                  {flag.description && <p className="text-xs text-muted-foreground mt-0.5">{flag.description}</p>}
                </div>
                <Switch
                  checked={flag.enabled}
                  onCheckedChange={async (checked) => {
                    const token = localStorage.getItem("token");
                    if (!token) return;
                    await fetch(`${API_URL}/api/feature-flags/${flag.key}`, {
                      method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                      body: JSON.stringify({ enabled: checked }),
                    });
                    setFlags(flags.map(f => f.key === flag.key ? { ...f, enabled: checked } : f));
                  }}
                />
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
