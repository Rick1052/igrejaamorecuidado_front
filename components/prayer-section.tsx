"use client";

import { Check, HandHeart, LoaderCircle, Send, Sparkles } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";
import type { PrayerKind, Section } from "@/lib/types";
import { Paragraphs, RichTitle } from "./rich-text";

type Status = "idle" | "sending" | "sent" | "error";

// Textos de cada aba. Na aba de oração, o título e o texto vêm da seção editável no painel.
const copy = {
  prayer: {
    tab: "Pedido de oração", field: "Pedido de oração", placeholder: "Escreva aqui pelo que você gostaria que orássemos.",
    send: "Enviar pedido", sentTitle: "Pedido recebido.", sentText: "Nossa equipe vai orar por você. Deus está atento a cada detalhe da sua vida.",
    again: "Enviar outro pedido", note: "Seu pedido é visto apenas pela equipe de intercessão da igreja."
  },
  testimony: {
    tab: "Testemunho", field: "Seu testemunho", placeholder: "Conte o que Deus fez: a oração respondida, a cura, a porta que se abriu.",
    send: "Enviar testemunho", sentTitle: "Obrigado por compartilhar!", sentText: "Deus seja louvado pelo que Ele fez na sua vida. Nossa equipe vai ler com carinho.",
    again: "Contar outro testemunho", note: "A equipe lê antes de qualquer publicação. Nada é compartilhado sem a sua autorização."
  }
} as const;

const testimonyHeading = { eyebrow: "TESTEMUNHOS", title: "Conte o que\n*Deus fez por você.*", text: "Seu testemunho fortalece a fé de quem ouve. Conte para a gente a resposta de oração, a cura, a virada que Deus trouxe." };

// Formulário público de pedidos de oração e testemunhos. Os envios vão para a API e aparecem só no painel administrativo.
// O endereço #testemunho abre a seção já na aba de testemunho.
export function PrayerSection({ section }: { section: Section }) {
  const [kind, setKind] = useState<PrayerKind>("prayer");
  const [status, setStatus] = useState<Status>("idle");
  const [message, setMessage] = useState("");
  const text = copy[kind];
  const heading = kind === "prayer" ? section : testimonyHeading;

  useEffect(() => {
    const sync = () => {
      if (window.location.hash === "#testemunho") switchTo("testimony");
      else if (window.location.hash === `#${section.id}`) switchTo("prayer");
    };
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, [section.id]);

  function switchTo(next: PrayerKind) {
    setKind(next); setStatus("idle"); setMessage("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    setStatus("sending"); setMessage("");
    try {
      const response = await fetch("/api/prayers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind, name: values.get("name"), contact: values.get("contact"), request: values.get("request"),
          allowPublish: values.get("allowPublish") === "on", website: values.get("website")
        })
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        setStatus("error");
        setMessage(result.message || "Não foi possível enviar agora. Tente novamente em instantes.");
        return;
      }
      form.reset();
      setStatus("sent");
    } catch {
      setStatus("error");
      setMessage("Sem conexão com o servidor. Confira a internet e tente novamente.");
    }
  }

  const Icon = kind === "prayer" ? HandHeart : Sparkles;

  return <section className="prayer section" id={section.id}>
    <span id="testemunho" className="prayer-anchor" aria-hidden="true" />
    <div className="wrap prayer-grid">
      <div className="prayer-copy">
        {heading.eyebrow && <p className="eyebrow dark">{heading.eyebrow}</p>}
        <h2><RichTitle text={heading.title} /></h2>
        <Paragraphs text={heading.text} />
      </div>
      <div>
        <div className="prayer-tabs" role="tablist" aria-label="O que você quer enviar?">
          {(["prayer", "testimony"] as const).map(option => {
            const TabIcon = option === "prayer" ? HandHeart : Sparkles;
            return <button key={option} type="button" role="tab" aria-selected={kind === option} className={kind === option ? "active" : undefined} onClick={() => switchTo(option)}>
              <TabIcon /> {copy[option].tab}
            </button>;
          })}
        </div>
        <div className="prayer-card" role="tabpanel">
          {status === "sent" ? <div className="prayer-sent" role="status">
            <Check />
            <h3>{text.sentTitle}</h3>
            <p>{text.sentText}</p>
            <button className="button button-outline" onClick={() => setStatus("idle")}>{text.again}</button>
            <button className="prayer-switch" onClick={() => switchTo(kind === "prayer" ? "testimony" : "prayer")}>{kind === "prayer" ? "Quer contar um testemunho?" : "Precisa de oração?"}</button>
          </div> : <form className="prayer-form" onSubmit={submit} key={kind}>
            <Icon className="giving-icon" />
            <label><span>Seu nome <em>(opcional)</em></span><input name="name" maxLength={80} autoComplete="name" /></label>
            <label><span>WhatsApp ou e-mail <em>(opcional, se quiser que a gente entre em contato)</em></span><input name="contact" maxLength={120} autoComplete="email" /></label>
            <label>{text.field}<textarea name="request" rows={5} minLength={3} maxLength={kind === "prayer" ? 2000 : 4000} required placeholder={text.placeholder} /></label>
            {kind === "testimony" && <label className="prayer-check"><input type="checkbox" name="allowPublish" /><span>Autorizo a IAC a compartilhar este testemunho no culto ou nas redes sociais</span></label>}
            {/* Armadilha para robôs: fica fora da tela e pessoas não a preenchem. */}
            <label className="prayer-trap" aria-hidden="true">Site<input name="website" tabIndex={-1} autoComplete="off" /></label>
            {status === "error" && <p className="form-message error" role="alert">{message}</p>}
            <button className="button button-dark" disabled={status === "sending"}>{status === "sending" ? <LoaderCircle className="spin" /> : <Send />} {text.send}</button>
            <small>{text.note}</small>
          </form>}
        </div>
      </div>
    </div>
  </section>;
}
