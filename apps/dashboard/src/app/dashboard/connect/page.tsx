"use client";

import { useEffect, useState, useCallback } from "react";
import { QRCodeSVG } from "qrcode.react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Smartphone, RefreshCw, Wifi, WifiOff, Loader2,
  CheckCircle2, XCircle, QrCode, Unplug, Phone, User, Globe, LogOut,
} from "lucide-react";
import { Separator } from "@/components/ui/separator";

type ConnectionState = "connected" | "disconnected" | "reconnecting" | "warming";

interface AccountInfo {
  phoneNumber: string;
  name: string;
  platform: string;
}

function formatPhone(phone: string): string {
  // Format: +91 98765 43210
  if (phone.length >= 10) {
    const cc = phone.slice(0, phone.length - 10);
    const rest = phone.slice(phone.length - 10);
    return `+${cc} ${rest.slice(0, 5)} ${rest.slice(5)}`;
  }
  return `+${phone}`;
}

export default function ConnectPage() {
  const [token, setToken] = useState<string | null>(null);
  const [qrData, setQrData] = useState<string | null>(null);
  const [connectionState, setConnectionState] = useState<ConnectionState>("disconnected");
  const [accountInfo, setAccountInfo] = useState<AccountInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Fetch token from localStorage
  useEffect(() => {
    const t = localStorage.getItem("token");
    setToken(t);
  }, []);

  // Fetch initial QR/status
  const fetchQRStatus = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.getWhatsAppQR(token);
      setQrData(res.data.qr);
      setConnectionState(res.data.state as ConnectionState);
      if (res.data.account) setAccountInfo(res.data.account);
    } catch (err: any) {
      setError(err.message || "Failed to fetch status");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    fetchQRStatus();
  }, [fetchQRStatus]);

  // Poll for status updates every 5s (reliable fallback since SSE is managed by layout)
  useEffect(() => {
    if (!token) return;

    const poll = async () => {
      try {
        const res = await api.getWhatsAppQR(token);
        setQrData(res.data.qr);
        setConnectionState(res.data.state as ConnectionState);
        if (res.data.account) setAccountInfo(res.data.account);
      } catch { /* ignore polling errors */ }
    };

    const interval = setInterval(poll, 5000);
    return () => clearInterval(interval);
  }, [token]);

  const handleReconnect = async () => {
    if (!token) return;
    setActionLoading("reconnect");
    setError(null);
    try {
      await api.reconnectWhatsApp(token);
      // Server will push QR via SSE
    } catch (err: any) {
      setError(err.message || "Failed to reconnect");
    } finally {
      setActionLoading(null);
    }
  };

  const handleDisconnect = async () => {
    if (!token) return;
    setActionLoading("disconnect");
    setError(null);
    try {
      await api.disconnectWhatsApp(token);
      setQrData(null);
      setConnectionState("disconnected");
    } catch (err: any) {
      setError(err.message || "Failed to disconnect");
    } finally {
      setActionLoading(null);
    }
  };

  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [clearDataOnLogout, setClearDataOnLogout] = useState(false);

  const handleLogout = async () => {
    if (!token) return;
    if (!showLogoutConfirm) {
      setShowLogoutConfirm(true);
      return;
    }
    setActionLoading("logout");
    setError(null);
    try {
      await api.logoutWhatsApp(token, clearDataOnLogout);
      setQrData(null);
      setAccountInfo(null);
      setConnectionState("disconnected");
      setShowLogoutConfirm(false);
      setClearDataOnLogout(false);
    } catch (err: any) {
      setError(err.message || "Failed to logout");
    } finally {
      setActionLoading(null);
    }
  };

  const statusConfig: Record<ConnectionState, { label: string; color: string; icon: typeof Wifi; bgGlow: string }> = {
    connected: { label: "Connected", color: "text-emerald-400", icon: CheckCircle2, bgGlow: "shadow-emerald-500/20" },
    disconnected: { label: "Disconnected", color: "text-red-400", icon: XCircle, bgGlow: "shadow-red-500/20" },
    reconnecting: { label: "Reconnecting...", color: "text-amber-400", icon: Loader2, bgGlow: "shadow-amber-500/20" },
    warming: { label: "Warming Up...", color: "text-amber-400", icon: Loader2, bgGlow: "shadow-amber-500/20" },
  };

  const status = statusConfig[connectionState] || statusConfig.disconnected;
  const StatusIcon = status.icon;

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold tracking-tight">WhatsApp Connection</h1>
        <p className="text-muted-foreground mt-1">
          Link your WhatsApp account to enable the AI agent
        </p>
      </div>

      {/* Status Card */}
      <Card className={`border-border/50 shadow-lg ${status.bgGlow}`}>
        <CardContent className="pt-6">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-4">
              <div className={`w-12 h-12 rounded-2xl flex items-center justify-center ${
                connectionState === "connected" 
                  ? "bg-emerald-500/10" 
                  : connectionState === "disconnected"
                  ? "bg-red-500/10"
                  : "bg-amber-500/10"
              }`}>
                <StatusIcon className={`w-6 h-6 ${status.color} ${
                  connectionState === "reconnecting" || connectionState === "warming" ? "animate-spin" : ""
                }`} />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">Connection Status</p>
                <p className={`text-lg font-semibold ${status.color}`}>{status.label}</p>
              </div>
            </div>
            <div className="flex gap-2">
              {connectionState === "connected" ? (
                <>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleDisconnect}
                  disabled={actionLoading !== null}
                  className="border-red-500/30 text-red-400 hover:bg-red-500/10 hover:text-red-300"
                >
                  {actionLoading === "disconnect" ? (
                    <Loader2 className="w-4 h-4 animate-spin mr-2" />
                  ) : (
                    <Unplug className="w-4 h-4 mr-2" />
                  )}
                  Disconnect
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleLogout}
                  disabled={actionLoading !== null}
                  className="border-amber-500/30 text-amber-400 hover:bg-amber-500/10 hover:text-amber-300"
                >
                  {actionLoading === "logout" ? (
                    <Loader2 className="w-4 h-4 animate-spin mr-2" />
                  ) : (
                    <LogOut className="w-4 h-4 mr-2" />
                  )}
                  Switch Device
                </Button>
                </>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleReconnect}
                  disabled={actionLoading !== null}
                  className="border-emerald-500/30 text-emerald-400 hover:bg-emerald-500/10 hover:text-emerald-300"
                >
                  {actionLoading === "reconnect" ? (
                    <Loader2 className="w-4 h-4 animate-spin mr-2" />
                  ) : (
                    <RefreshCw className="w-4 h-4 mr-2" />
                  )}
                  Reconnect
                </Button>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Error */}
      {error && (
        <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 text-sm">
          {error}
        </div>
      )}

      {/* Switch Device Confirmation */}
      {showLogoutConfirm && (
        <Card className="border-amber-500/30 bg-amber-500/5">
          <CardContent className="pt-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-500/10 flex items-center justify-center flex-shrink-0">
                <LogOut className="w-5 h-5 text-amber-400" />
              </div>
              <div>
                <h3 className="font-semibold text-amber-400">Switch WhatsApp Device</h3>
                <p className="text-sm text-muted-foreground mt-1">
                  This will unlink the current WhatsApp number. You&apos;ll need to scan a new QR code to connect a different device.
                </p>
              </div>
            </div>

            <Separator />

            <label className="flex items-center gap-3 cursor-pointer p-3 rounded-lg bg-background/50 hover:bg-background/80 transition-colors">
              <input
                type="checkbox"
                checked={clearDataOnLogout}
                onChange={(e) => setClearDataOnLogout(e.target.checked)}
                className="w-4 h-4 rounded border-border accent-red-500"
              />
              <div>
                <p className="text-sm font-medium">Clear all chats and logs</p>
                <p className="text-xs text-muted-foreground">
                  Delete all conversations, messages, AI logs, and usage data. This cannot be undone.
                </p>
              </div>
            </label>

            <div className="flex gap-2 justify-end">
              <Button
                variant="outline"
                size="sm"
                onClick={() => { setShowLogoutConfirm(false); setClearDataOnLogout(false); }}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                onClick={handleLogout}
                disabled={actionLoading === "logout"}
                className={clearDataOnLogout 
                  ? "bg-red-600 hover:bg-red-700" 
                  : "bg-amber-600 hover:bg-amber-700"
                }
              >
                {actionLoading === "logout" ? (
                  <Loader2 className="w-4 h-4 animate-spin mr-2" />
                ) : (
                  <LogOut className="w-4 h-4 mr-2" />
                )}
                {clearDataOnLogout ? "Logout & Clear Data" : "Confirm Logout"}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* QR Code Section */}
      {connectionState !== "connected" && (
        <Card className="border-border/50">
          <CardHeader className="text-center pb-2">
            <CardTitle className="flex items-center justify-center gap-2 text-lg">
              <QrCode className="w-5 h-5 text-emerald-400" />
              Scan QR Code
            </CardTitle>
            <CardDescription>
              Open WhatsApp on your phone → Menu → Linked Devices → Link a Device
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex flex-col items-center justify-center py-8">
              {loading ? (
                <div className="w-64 h-64 flex items-center justify-center">
                  <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
                </div>
              ) : qrData ? (
                <div className="relative group">
                  {/* Glow effect */}
                  <div className="absolute -inset-4 bg-emerald-500/10 rounded-3xl blur-xl group-hover:bg-emerald-500/15 transition-all duration-500" />
                  <div className="relative bg-white p-6 rounded-2xl shadow-xl">
                    <QRCodeSVG
                      value={qrData}
                      size={256}
                      level="M"
                      bgColor="#ffffff"
                      fgColor="#000000"
                      includeMargin={false}
                    />
                  </div>
                  <p className="text-center text-xs text-muted-foreground mt-4 animate-pulse">
                    Waiting for scan...
                  </p>
                </div>
              ) : connectionState === "reconnecting" || connectionState === "warming" ? (
                <div className="w-64 h-64 flex flex-col items-center justify-center gap-3 text-muted-foreground">
                  <Loader2 className="w-8 h-8 animate-spin text-amber-400" />
                  <p className="text-sm">Generating QR code...</p>
                </div>
              ) : (
                <div className="w-64 h-64 flex flex-col items-center justify-center gap-4 border-2 border-dashed border-border/50 rounded-2xl">
                  <WifiOff className="w-8 h-8 text-muted-foreground/50" />
                  <div className="text-center">
                    <p className="text-sm text-muted-foreground">No QR code available</p>
                    <p className="text-xs text-muted-foreground/70 mt-1">Click Reconnect to generate one</p>
                  </div>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Connected State — Account Details */}
      {connectionState === "connected" && (
        <Card className="border-emerald-500/20 bg-emerald-500/5">
          <CardContent className="pt-6">
            <div className="flex flex-col items-center text-center gap-4 py-6">
              {/* Avatar */}
              <div className="relative">
                <div className="w-20 h-20 rounded-full bg-gradient-to-br from-emerald-500 to-emerald-600 flex items-center justify-center shadow-lg shadow-emerald-500/20">
                  <span className="text-2xl font-bold text-white">
                    {accountInfo?.name?.charAt(0)?.toUpperCase() || "W"}
                  </span>
                </div>
                <div className="absolute -bottom-1 -right-1 w-6 h-6 rounded-full bg-emerald-500 border-2 border-background flex items-center justify-center">
                  <CheckCircle2 className="w-3.5 h-3.5 text-white" />
                </div>
              </div>

              <div>
                <h3 className="text-lg font-semibold text-emerald-400">WhatsApp Connected!</h3>
                <p className="text-sm text-muted-foreground mt-1">
                  Your AI agent is active and processing messages
                </p>
              </div>

              <Badge variant="outline" className="border-emerald-500/30 text-emerald-400">
                <Wifi className="w-3 h-3 mr-1" /> Live
              </Badge>
            </div>

            {accountInfo && (
              <>
                <Separator className="my-4" />
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 py-2">
                  {/* Phone Number */}
                  <div className="flex items-center gap-3 p-3 rounded-xl bg-background/50">
                    <div className="w-9 h-9 rounded-lg bg-emerald-500/10 flex items-center justify-center flex-shrink-0">
                      <Phone className="w-4 h-4 text-emerald-400" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-[11px] text-muted-foreground uppercase tracking-wider">Phone</p>
                      <p className="text-sm font-medium truncate">{formatPhone(accountInfo.phoneNumber)}</p>
                    </div>
                  </div>

                  {/* Name */}
                  <div className="flex items-center gap-3 p-3 rounded-xl bg-background/50">
                    <div className="w-9 h-9 rounded-lg bg-emerald-500/10 flex items-center justify-center flex-shrink-0">
                      <User className="w-4 h-4 text-emerald-400" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-[11px] text-muted-foreground uppercase tracking-wider">Name</p>
                      <p className="text-sm font-medium truncate">{accountInfo.name}</p>
                    </div>
                  </div>

                  {/* Platform */}
                  <div className="flex items-center gap-3 p-3 rounded-xl bg-background/50">
                    <div className="w-9 h-9 rounded-lg bg-emerald-500/10 flex items-center justify-center flex-shrink-0">
                      <Globe className="w-4 h-4 text-emerald-400" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-[11px] text-muted-foreground uppercase tracking-wider">Platform</p>
                      <p className="text-sm font-medium">{accountInfo.platform}</p>
                    </div>
                  </div>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      )}

      {/* Instructions */}
      <Card className="border-border/50">
        <CardHeader>
          <CardTitle className="text-base">How to connect</CardTitle>
        </CardHeader>
        <CardContent>
          <ol className="space-y-3">
            {[
              "Open WhatsApp on your phone",
              'Tap "Menu" (⋮) or "Settings" on iOS',
              'Select "Linked Devices"',
              'Tap "Link a Device"',
              "Point your phone camera at the QR code above",
            ].map((step, i) => (
              <li key={i} className="flex items-start gap-3">
                <span className="flex-shrink-0 w-6 h-6 rounded-full bg-emerald-500/10 text-emerald-400 text-xs font-bold flex items-center justify-center mt-0.5">
                  {i + 1}
                </span>
                <span className="text-sm text-muted-foreground">{step}</span>
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>
    </div>
  );
}
