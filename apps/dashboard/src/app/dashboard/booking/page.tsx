"use client";

import { useEffect, useState, useCallback } from "react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import {
  CalendarDays, Clock, User, Phone, CheckCircle, XCircle,
  AlertTriangle, Plus, RefreshCw, Hash,
} from "lucide-react";
import Link from "next/link";

const BUSINESS_TZ = "Asia/Kolkata";

const STATUS_COLORS: Record<string, string> = {
  PENDING: "bg-amber-500/10 text-amber-400 border-amber-500/20",
  CONFIRMED: "bg-emerald-500/10 text-emerald-400 border-emerald-500/20",
  CANCELLED: "bg-red-500/10 text-red-400 border-red-500/20",
  RESCHEDULED: "bg-blue-500/10 text-blue-400 border-blue-500/20",
  COMPLETED: "bg-slate-500/10 text-slate-400 border-slate-500/20",
  NO_SHOW: "bg-orange-500/10 text-orange-400 border-orange-500/20",
};

export default function BookingPage() {
  const [token, setToken] = useState("");
  const [appointments, setAppointments] = useState<any[]>([]);
  const [metrics, setMetrics] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState("today");
  const [showCreate, setShowCreate] = useState(false);
  const [createForm, setCreateForm] = useState({
    customerName: "", phoneNumber: "", date: "", startTime: "", endTime: "",
  });

  useEffect(() => {
    setToken(localStorage.getItem("token") || "");
  }, []);

  const loadData = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      // Get today's date in business timezone (not UTC)
      const todayFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TZ });
      const today = todayFormatter.format(new Date());
      const params: Record<string, string> = {};

      if (tab === "today") {
        params.from = `${today}T00:00:00Z`;
        params.to = `${today}T23:59:59Z`;
      } else if (tab === "upcoming") {
        params.from = new Date().toISOString();
      } else if (tab === "cancelled") {
        params.status = "CANCELLED";
      } else if (tab === "pending") {
        params.status = "PENDING";
      }

      const [aptRes, metRes] = await Promise.all([
        api.getAppointments(token, params),
        api.getBookingMetrics(token),
      ]);
      setAppointments(aptRes.data || []);
      setMetrics(metRes.data);
    } catch { /* ignore */ }
    setLoading(false);
  }, [token, tab]);

  useEffect(() => { loadData(); }, [loadData]);

  const handleStatusUpdate = async (id: string, status: string) => {
    try {
      await api.updateAppointmentStatus(token, id, status);
      loadData();
    } catch { /* ignore */ }
  };

  const handleCreate = async () => {
    try {
      // Build ISO strings explicitly — form values are in business timezone
      // Append timezone offset for IST (+05:30) to avoid browser-local interpretation
      const startTimeUtc = new Date(`${createForm.date}T${createForm.startTime}:00+05:30`).toISOString();
      const endTimeUtc = new Date(`${createForm.date}T${createForm.endTime}:00+05:30`).toISOString();
      await api.createAppointment(token, {
        customerName: createForm.customerName,
        phoneNumber: createForm.phoneNumber,
        startTimeUtc,
        endTimeUtc,
        createdBy: "admin",
      });
      setShowCreate(false);
      setCreateForm({ customerName: "", phoneNumber: "", date: "", startTime: "", endTime: "" });
      loadData();
    } catch { /* ignore */ }
  };

  const formatTime = (iso: string) =>
    new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true, timeZone: BUSINESS_TZ });

  const formatDate = (iso: string) =>
    new Date(iso).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: BUSINESS_TZ });

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <CalendarDays className="w-6 h-6 text-emerald-500" />
            Appointments
          </h1>
          <p className="text-muted-foreground text-sm mt-1">Manage bookings, availability, and reminders</p>
        </div>
        <div className="flex items-center gap-2">
          <Link href="/dashboard/booking/availability">
            <Button variant="outline" size="sm"><Clock className="w-4 h-4 mr-1" />Availability</Button>
          </Link>
          <Link href="/dashboard/booking/settings">
            <Button variant="outline" size="sm">Settings</Button>
          </Link>
          <Dialog open={showCreate} onOpenChange={setShowCreate}>
            <DialogTrigger
              render={
                <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700">
                  <Plus className="w-4 h-4 mr-1" />New Booking
                </Button>
              }
            />
            <DialogContent>
              <DialogHeader><DialogTitle>Create Appointment</DialogTitle></DialogHeader>
              <div className="space-y-3 mt-2">
                <Input placeholder="Customer Name" value={createForm.customerName} onChange={e => setCreateForm(f => ({ ...f, customerName: e.target.value }))} />
                <Input placeholder="Phone Number" value={createForm.phoneNumber} onChange={e => setCreateForm(f => ({ ...f, phoneNumber: e.target.value }))} />
                <Input type="date" value={createForm.date} onChange={e => setCreateForm(f => ({ ...f, date: e.target.value }))} />
                <div className="flex gap-2">
                  <Input type="time" value={createForm.startTime} onChange={e => setCreateForm(f => ({ ...f, startTime: e.target.value }))} />
                  <Input type="time" value={createForm.endTime} onChange={e => setCreateForm(f => ({ ...f, endTime: e.target.value }))} />
                </div>
                <Button className="w-full bg-emerald-600 hover:bg-emerald-700" onClick={handleCreate}>Create</Button>
              </div>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      {/* Metrics Cards */}
      {metrics && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          {[
            { label: "Today", value: metrics.todayBookings, icon: CalendarDays, color: "text-emerald-400" },
            { label: "Upcoming", value: metrics.upcomingBookings, icon: Clock, color: "text-blue-400" },
            { label: "Completed", value: metrics.completedCount, icon: CheckCircle, color: "text-slate-400" },
            { label: "Cancelled", value: metrics.cancelledCount, icon: XCircle, color: "text-red-400" },
            { label: "No-Show", value: metrics.noShowCount, icon: AlertTriangle, color: "text-orange-400" },
          ].map(m => (
            <Card key={m.label} className="p-4 bg-card/50 border-border/50">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs text-muted-foreground">{m.label}</p>
                  <p className="text-2xl font-bold mt-1">{m.value}</p>
                </div>
                <m.icon className={`w-5 h-5 ${m.color}`} />
              </div>
            </Card>
          ))}
        </div>
      )}

      {/* Tabs */}
      <Tabs value={tab} onValueChange={setTab}>
        <div className="flex items-center justify-between">
          <TabsList>
            <TabsTrigger value="today">Today</TabsTrigger>
            <TabsTrigger value="upcoming">Upcoming</TabsTrigger>
            <TabsTrigger value="pending">Pending</TabsTrigger>
            <TabsTrigger value="cancelled">Cancelled</TabsTrigger>
            <TabsTrigger value="all">All</TabsTrigger>
          </TabsList>
          <Button variant="ghost" size="sm" onClick={loadData}><RefreshCw className="w-4 h-4" /></Button>
        </div>

        <TabsContent value={tab} className="mt-4">
          {loading ? (
            <div className="text-center py-12 text-muted-foreground">Loading...</div>
          ) : appointments.length === 0 ? (
            <div className="text-center py-12 text-muted-foreground">No appointments found</div>
          ) : (
            <div className="space-y-2">
              {appointments.map(apt => (
                <Card key={apt.id} className="p-4 bg-card/50 border-border/50 hover:bg-card/70 transition">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-4">
                      <div className="w-12 h-12 rounded-xl bg-emerald-500/10 flex items-center justify-center">
                        <User className="w-5 h-5 text-emerald-400" />
                      </div>
                      <div>
                        <p className="font-medium">{apt.customerName}</p>
                        <div className="flex items-center gap-3 text-xs text-muted-foreground mt-1">
                          {apt.shortId && (
                            <span className="flex items-center gap-1 font-mono text-emerald-400"><Hash className="w-3 h-3" />{apt.shortId}</span>
                          )}
                          <span className="flex items-center gap-1"><Phone className="w-3 h-3" />{apt.phoneNumber}</span>
                          <span className="flex items-center gap-1"><CalendarDays className="w-3 h-3" />{formatDate(apt.startTimeUtc)}</span>
                          <span className="flex items-center gap-1"><Clock className="w-3 h-3" />{formatTime(apt.startTimeUtc)} — {formatTime(apt.endTimeUtc)}</span>
                        </div>
                        <p className="text-[10px] text-muted-foreground/50 font-mono mt-0.5">{apt.id}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant="outline" className={STATUS_COLORS[apt.status] || ""}>{apt.status}</Badge>
                      {(apt.status === "PENDING" || apt.status === "CONFIRMED") && (
                        <div className="flex gap-1">
                          {apt.status === "PENDING" && (
                            <Button variant="ghost" size="sm" className="text-emerald-400 hover:text-emerald-300" onClick={() => handleStatusUpdate(apt.id, "CONFIRMED")}>
                              <CheckCircle className="w-4 h-4" />
                            </Button>
                          )}
                          <Button variant="ghost" size="sm" className="text-slate-400 hover:text-slate-300" onClick={() => handleStatusUpdate(apt.id, "COMPLETED")}>
                            <CheckCircle className="w-4 h-4" />
                          </Button>
                          <Button variant="ghost" size="sm" className="text-orange-400 hover:text-orange-300" onClick={() => handleStatusUpdate(apt.id, "NO_SHOW")}>
                            <AlertTriangle className="w-4 h-4" />
                          </Button>
                          <Button variant="ghost" size="sm" className="text-red-400 hover:text-red-300" onClick={() => handleStatusUpdate(apt.id, "CANCELLED")}>
                            <XCircle className="w-4 h-4" />
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>
                  {apt.notes && <p className="text-xs text-muted-foreground mt-2 ml-16">{apt.notes}</p>}
                  {apt.calendarSyncStatus === "FAILED" && (
                    <p className="text-xs text-red-400 mt-1 ml-16">⚠ Calendar sync failed</p>
                  )}
                </Card>
              ))}
            </div>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
