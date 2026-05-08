"use client";

import { useEffect, useState, useRef, useCallback, use } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Send, Bot, User, Cpu, AlertTriangle, ArrowLeft, Tag, StickyNote, Trash2 } from "lucide-react";
import Link from "next/link";
import { api } from "@/lib/api";

function formatPhone(phone: string): string {
  if (phone.length > 12) return phone;
  if (phone.length >= 10) {
    const cc = phone.slice(0, phone.length - 10);
    const rest = phone.slice(phone.length - 10);
    return `+${cc} ${rest.slice(0, 5)} ${rest.slice(5)}`;
  }
  return `+${phone}`;
}

const SENDER_COLORS: Record<string, string> = {
  USER: "bg-zinc-700", AI: "bg-emerald-600", HUMAN: "bg-blue-600", SYSTEM: "bg-amber-600/80",
};
const SENDER_ICONS: Record<string, any> = { USER: User, AI: Bot, HUMAN: User, SYSTEM: Cpu };

export default function ChatDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [chat, setChat] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const [notes, setNotes] = useState("");
  const [tagInput, setTagInput] = useState("");
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const prevMessageCount = useRef(0);

  // Scroll to bottom when new messages arrive
  const scrollToBottom = useCallback(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, []);

  const fetchChat = useCallback(async (showLoading = false) => {
    const token = localStorage.getItem("token");
    if (!token) return;
    if (showLoading) setLoading(true);
    try {
      const res = await api.getChat(token, id);
      if (res.success) {
        setChat(res.data);
        if (showLoading) setNotes(res.data.notes || "");
        // Auto-scroll if new messages arrived
        const newCount = res.data.messages?.length || 0;
        if (newCount > prevMessageCount.current) {
          prevMessageCount.current = newCount;
          setTimeout(scrollToBottom, 100);
        }
      }
    } catch { /* ignore */ }
    finally { if (showLoading) setLoading(false); }
  }, [id, scrollToBottom]);

  // Initial fetch
  useEffect(() => {
    fetchChat(true);
  }, [fetchChat]);

  // Poll for new messages every 3 seconds
  useEffect(() => {
    const interval = setInterval(() => fetchChat(false), 3000);
    return () => clearInterval(interval);
  }, [fetchChat]);

  // Scroll on initial load
  useEffect(() => {
    if (chat?.messages?.length) {
      setTimeout(scrollToBottom, 300);
    }
  }, [loading, chat?.messages?.length, scrollToBottom]);

  const sendReply = async () => {
    if (!reply.trim()) return;
    const token = localStorage.getItem("token");
    if (!token) return;
    setSending(true);
    try {
      await api.sendMessage(token, id, reply);
      setReply("");
      // Immediate refresh after sending
      await fetchChat(false);
    } finally { setSending(false); }
  };

  const updateStatus = async (status: string) => {
    const token = localStorage.getItem("token");
    if (!token) return;
    await api.updateChat(token, id, { status });
    await fetchChat(false);
  };

  const saveNotes = async () => {
    const token = localStorage.getItem("token");
    if (!token) return;
    await api.updateChat(token, id, { notes });
  };

  const addTag = async () => {
    if (!tagInput.trim() || !chat) return;
    const token = localStorage.getItem("token");
    if (!token) return;
    const tags = [...(chat.tags || []), tagInput.trim()];
    await api.updateChat(token, id, { tags });
    setTagInput("");
    await fetchChat(false);
  };

  const clearContext = async () => {
    if (!confirm("Clear AI conversation context?")) return;
    const token = localStorage.getItem("token");
    if (!token) return;
    await api.clearContext(token, id);
  };

  if (loading) return <div className="space-y-4">{Array.from({length: 3}).map((_,i) => <Skeleton key={i} className="h-16 w-full" />)}</div>;
  if (!chat) return <div className="text-center text-muted-foreground p-8">Chat not found</div>;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-4">
        <Link href="/dashboard/chats"><Button variant="ghost" size="sm"><ArrowLeft className="w-4 h-4" /></Button></Link>
        <div className="w-10 h-10 rounded-full bg-muted flex items-center justify-center text-sm font-medium flex-shrink-0">
          {chat.customerName?.[0]?.toUpperCase() || chat.phoneNumber.slice(-2)}
        </div>
        <div className="flex-1">
          <h1 className="text-lg font-bold">{chat.customerName || formatPhone(chat.phoneNumber)}</h1>
          <p className="text-xs text-muted-foreground">{formatPhone(chat.phoneNumber)} {chat.language ? `· ${chat.language}` : ""}</p>
        </div>
        {chat.aiDisabledReason && <Badge variant="outline" className="bg-amber-500/10 text-amber-400 border-amber-500/20"><AlertTriangle className="w-3 h-3 mr-1" />{chat.aiDisabledReason}</Badge>}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Messages */}
        <div className="lg:col-span-2">
          <Card className="border-border/50">
            <ScrollArea className="h-[60vh] p-4">
              <div className="space-y-3">
                {chat.messages?.map((msg: any) => {
                  const Icon = SENDER_ICONS[msg.senderType] || Cpu;
                  const isUser = msg.senderType === "USER";
                  return (
                    <div key={msg.id} className={`flex gap-2 ${isUser ? "" : "flex-row-reverse"}`}>
                      <div className={`max-w-[75%] rounded-2xl px-4 py-2.5 text-sm ${SENDER_COLORS[msg.senderType] || "bg-zinc-700"} ${msg.senderType === "SYSTEM" ? "text-xs italic text-center mx-auto max-w-full" : ""}`}>
                        <div className="flex items-center gap-1.5 mb-1">
                          <Icon className="w-3 h-3 opacity-70" />
                          <span className="text-xs opacity-70">{msg.senderType}</span>
                          {msg.confidence != null && <Badge className={`text-[10px] h-4 ${msg.confidence >= 0.7 ? "bg-emerald-600" : msg.confidence >= 0.4 ? "bg-amber-600" : "bg-red-600"}`}>{Math.round(msg.confidence * 100)}%</Badge>}
                        </div>
                        {msg.content}
                        <div className="text-[10px] opacity-50 mt-1">{new Date(msg.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</div>
                      </div>
                    </div>
                  );
                })}
                <div ref={messagesEndRef} />
              </div>
            </ScrollArea>
            <Separator />
            <div className="p-3 flex gap-2">
              <Input placeholder="Type a manual reply..." value={reply} onChange={(e) => setReply(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && sendReply()} />
              <Button onClick={sendReply} disabled={sending || !reply.trim()} className="bg-emerald-600 hover:bg-emerald-700"><Send className="w-4 h-4" /></Button>
            </div>
          </Card>
        </div>

        {/* Controls */}
        <div className="space-y-4">
          <Card className="border-border/50">
            <CardHeader className="pb-3"><CardTitle className="text-sm">Chat Controls</CardTitle></CardHeader>
            <CardContent className="space-y-2">
              {["AI_ACTIVE", "HUMAN_ACTIVE", "PAUSED", "RESOLVED"].map((s) => (
                <Button key={s} variant={chat.status === s ? "default" : "outline"} size="sm" className={`w-full ${chat.status === s ? "bg-emerald-600" : ""}`} onClick={() => updateStatus(s)}>
                  {s.replace("_", " ")}
                </Button>
              ))}
              <Separator />
              <Button variant="outline" size="sm" className="w-full gap-2" onClick={clearContext}><Trash2 className="w-3 h-3" />Clear Context</Button>
            </CardContent>
          </Card>

          <Card className="border-border/50">
            <CardHeader className="pb-3"><CardTitle className="text-sm flex items-center gap-2"><StickyNote className="w-4 h-4" />Notes</CardTitle></CardHeader>
            <CardContent>
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={saveNotes} placeholder="Add notes..." rows={3} className="text-sm" />
            </CardContent>
          </Card>

          <Card className="border-border/50">
            <CardHeader className="pb-3"><CardTitle className="text-sm flex items-center gap-2"><Tag className="w-4 h-4" />Tags</CardTitle></CardHeader>
            <CardContent>
              <div className="flex flex-wrap gap-1.5 mb-2">
                {chat.tags?.map((tag: string) => <Badge key={tag} variant="secondary" className="text-xs">{tag}</Badge>)}
              </div>
              <div className="flex gap-2">
                <Input placeholder="Add tag" value={tagInput} onChange={(e) => setTagInput(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addTag()} className="text-sm" />
                <Button size="sm" variant="outline" onClick={addTag}>Add</Button>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
