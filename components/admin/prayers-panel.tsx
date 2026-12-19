"use client";

import { Check, Eye, HandHeart, LoaderCircle, Megaphone, MessageCircle, RefreshCw, RotateCcw, Sparkles, Trash2 } from "lucide-react";
import { useState } from "react";
import type { PrayerKind, PrayerRequest, PrayerStatus } from "@/lib/types";

type Filter = PrayerStatus | "all";

// Pedidos passam por "Em oração"; testemunhos só são lidos (novo → lido).
const kindConfig = {
  prayer: {
    id: "pedidos", title: "Pedidos de oração", Icon: HandHeart, item: "pedido",
    help: "Pedidos enviados pelo formulário do site. Só quem entra no painel consegue vê-los. A lista se atualiza sozinha a cada minuto.",
    labels: { new: "Novo", praying: "Em oração", done: "Concluído" } as Record<PrayerStatus, string>,
    filters: [{ value: "new", label: "Novos" }, { value: "praying", label: "Em oração" }, { value: "done", label: "Concluídos" }, { value: "all", label: "Todos" }] as { value: Filter; label: string }[],
    empty: "Nenhum pedido novo por enquanto.", loading: "Carregando pedidos…"
  },
  testimony: {
    id: "testemunhos", title: "Testemunhos", Icon: Sparkles, item: "testemunho",
    help: "Testemunhos enviados pelo formulário do site. Só compartilhe no culto ou nas redes os que estiverem marcados com “Autorizou compartilhar”.",
    labels: { new: "Novo", praying: "Lido", done: "Lido" } as Record<PrayerStatus, string>,
    filters: [{ value: "new", label: "Novos" }, { value: "done", label: "Lidos" }, { value: "all", label: "Todos" }] as { value: Filter; label: string }[],
    empty: "Nenhum testemunho novo por enquanto.", loading: "Carregando testemunhos…"
  }
};

export const prayerStatusLabels = kindConfig.prayer.labels;

const dateFormat = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

// Telefone vira link de WhatsApp; e-mail vira mailto. Qualquer outro texto aparece como está.
function contactLink(contact: string) {
  if (/^\S+@\S+\.\S+$/.test(contact)) return `mailto:${contact}`;
  const digits = contact.replace(/\D/g, "");
  if (digits.length >= 10 && digits.length <= 13) return `https://wa.me/${digits.length <= 11 ? `55${digits}` : digits}`;
  return null;
}

export function PrayersPanel({ kind = "prayer", prayers: all, loading, error, onRefresh, onStatus, onDelete }: {
  kind?: PrayerKind; prayers: PrayerRequest[]; loading: boolean; error: string;
  onRefresh: () => void; onStatus: (id: string, status: PrayerStatus) => Promise<void>; onDelete: (id: string) => Promise<void>;
}) {
  const config = kindConfig[kind];
  const [filter, setFilter] = useState<Filter>("new");
  const [busy, setBusy] = useState("");
  const prayers = all.filter(prayer => prayer.kind === kind);
  // Testemunho marcado como "em oração" (não deveria acontecer) conta como lido.
  const statusOf = (prayer: PrayerRequest): PrayerStatus => kind === "testimony" && prayer.status === "praying" ? "done" : prayer.status;
  const counts = { new: 0, praying: 0, done: 0, all: prayers.length };
  for (const prayer of prayers) counts[statusOf(prayer)]++;
  const visible = filter === "all" ? prayers : prayers.filter(prayer => statusOf(prayer) === filter);

  async function act(id: string, action: () => Promise<void>) {
    setBusy(id);
    try { await action(); } finally { setBusy(""); }
  }

  return <section className="admin-card" id={config.id}>
    <div className="admin-card-title">
      <div><span><config.Icon /></span><h2>{config.title}</h2></div>
      <button className="icon-text" onClick={onRefresh} disabled={loading}>{loading ? <LoaderCircle className="spin" /> : <RefreshCw />} Atualizar</button>
    </div>
    <p className="admin-help">{config.help}</p>
    <div className="prayer-filters" role="tablist" aria-label={`Filtrar ${config.title.toLowerCase()}`}>
      {config.filters.map(option => <button key={option.value} role="tab" aria-selected={filter === option.value} className={filter === option.value ? "active" : undefined} onClick={() => setFilter(option.value)}>
        {option.label} <span>{counts[option.value]}</span>
      </button>)}
    </div>
    {error && <p className="save-message error">{error}</p>}
    {!visible.length ? <p className="prayer-empty">{loading ? config.loading : filter === "new" ? config.empty : "Nada nesta lista."}</p> :
      <ul className="prayer-list">
        {visible.map(prayer => {
          const link = prayer.contact ? contactLink(prayer.contact) : null;
          const working = busy === prayer.id;
          const status = statusOf(prayer);
          return <li key={prayer.id} className={`prayer-item status-${status}`}>
            <div className="prayer-item-head">
              <div><strong>{prayer.name || "Anônimo"}</strong><time dateTime={prayer.createdAt}>{dateFormat.format(new Date(prayer.createdAt))}</time></div>
              <div className="prayer-badges">
                {kind === "testimony" && <span className={`publish-badge ${prayer.allowPublish ? "yes" : ""}`}><Megaphone /> {prayer.allowPublish ? "Autorizou compartilhar" : "Não autorizou compartilhar"}</span>}
                <span className={`status-badge ${status === "new" ? "on" : ""}`}>{config.labels[status]}</span>
              </div>
            </div>
            <p className="prayer-text">{prayer.request}</p>
            {prayer.contact && <p className="prayer-contact">Contato: {link ? <a href={link} target="_blank" rel="noreferrer"><MessageCircle /> {prayer.contact}</a> : prayer.contact}</p>}
            <div className="prayer-actions">
              {kind === "prayer" ? <>
                {status === "new" && <button className="icon-text" disabled={working} onClick={() => act(prayer.id, () => onStatus(prayer.id, "praying"))}><HandHeart /> Estou orando</button>}
                {status !== "done" && <button className="icon-text" disabled={working} onClick={() => act(prayer.id, () => onStatus(prayer.id, "done"))}><Check /> Concluir</button>}
                {status === "done" && <button className="icon-text" disabled={working} onClick={() => act(prayer.id, () => onStatus(prayer.id, "praying"))}><RotateCcw /> Reabrir</button>}
              </> : <>
                {status === "new" && <button className="icon-text" disabled={working} onClick={() => act(prayer.id, () => onStatus(prayer.id, "done"))}><Eye /> Marcar como lido</button>}
                {status === "done" && <button className="icon-text" disabled={working} onClick={() => act(prayer.id, () => onStatus(prayer.id, "new"))}><RotateCcw /> Marcar como novo</button>}
              </>}
              <button className="icon-text remove-image" disabled={working} onClick={() => { if (window.confirm(`Excluir este ${config.item}? Não é possível desfazer.`)) act(prayer.id, () => onDelete(prayer.id)); }}><Trash2 /> Excluir</button>
              {working && <LoaderCircle className="spin" />}
            </div>
          </li>;
        })}
      </ul>}
  </section>;
}
