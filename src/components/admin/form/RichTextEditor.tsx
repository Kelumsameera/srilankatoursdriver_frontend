"use client";
import { useContext, useEffect, useState } from "react";
import { useEditor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import { TableKit } from "@tiptap/extension-table";
import Youtube from "@tiptap/extension-youtube";
import { editorHtml, HTML_MARKER } from "@/lib/rich-text";
import { Button, Input, Modal, Select } from "../ui";
import { MediaLibrary } from "../MediaLibrary";
import { FormReadOnly } from "./access";
const MediaImage = Image.extend({ addAttributes() { return { ...this.parent?.(), "data-media-id": { default: null }, "data-public-id": { default: null } }; } });
export function RichTextEditor({ value, onChange, id }: { value: string; onChange: (value: string) => void; id: string }) {
  const readOnly = useContext(FormReadOnly);
  const [media, setMedia] = useState(false);
  const [mode, setMode] = useState<"link" | "youtube" | null>(null);
  const [url, setUrl] = useState("");
  const editor = useEditor({ extensions: [StarterKit, MediaImage, TableKit, Youtube.configure({ nocookie: true })], immediatelyRender: false, content: editorHtml(value ?? ""), editable: !readOnly, editorProps: { attributes: { id, role: "textbox", "aria-label": "Rich text content", "aria-multiline": "true", class: "prose-cms min-h-48 p-4 outline-none" } }, onUpdate: ({ editor }) => onChange(HTML_MARKER + editor.getHTML()) });
  useEffect(() => { if (editor && editorHtml(value ?? "") !== editor.getHTML()) editor.commands.setContent(editorHtml(value ?? ""), { emitUpdate: false }); }, [value, editor]);
  useEffect(() => { editor?.setEditable(!readOnly); }, [editor, readOnly]);
  if (!editor) return <div className="h-48 animate-pulse rounded-lg bg-slate-100" />;
  const tool = (label: string, action: () => unknown) => <button type="button" disabled={readOnly} onMouseDown={event => event.preventDefault()} onClick={() => action()} className="min-h-10 rounded px-3 text-sm hover:bg-slate-200">{label}</button>;
  return <div className="min-w-0 overflow-hidden rounded-lg border border-slate-300">
    <div className="flex flex-wrap items-center gap-1 border-b border-slate-200 bg-slate-50 p-1" role="toolbar" aria-label="Text formatting">
      <Select aria-label="Heading level" disabled={readOnly} defaultValue="0" onChange={event => { const level = Number(event.target.value); if (level) editor.chain().focus().toggleHeading({ level: level as 2 | 3 }).run(); else editor.chain().focus().setParagraph().run(); }} className="w-auto"><option value="0">Paragraph</option><option value="2">Heading 2</option><option value="3">Heading 3</option></Select>
      {tool("Bold", () => editor.chain().focus().toggleBold().run())}{tool("Italic", () => editor.chain().focus().toggleItalic().run())}
      {tool("Bullet list", () => editor.chain().focus().toggleBulletList().run())}{tool("Numbered list", () => editor.chain().focus().toggleOrderedList().run())}{tool("Quote", () => editor.chain().focus().toggleBlockquote().run())}
      {tool("Link", () => { setUrl(editor.getAttributes("link").href ?? ""); setMode("link"); })}{tool("Remove link", () => editor.chain().focus().unsetLink().run())}
      {tool("Image", () => setMedia(true))}{tool("YouTube", () => { setUrl(""); setMode("youtube"); })}
      {tool("Table", () => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run())}
      {tool("Add row", () => editor.chain().focus().addRowAfter().run())}{tool("Add column", () => editor.chain().focus().addColumnAfter().run())}{tool("Remove row", () => editor.chain().focus().deleteRow().run())}{tool("Remove column", () => editor.chain().focus().deleteColumn().run())}{tool("Remove table", () => editor.chain().focus().deleteTable().run())}
      {tool("Undo", () => editor.chain().focus().undo().run())}{tool("Redo", () => editor.chain().focus().redo().run())}
    </div>
    <div className="overflow-x-auto bg-white"><EditorContent editor={editor} /></div>
    <Modal open={media} onClose={() => setMedia(false)} title="Choose image" wide><MediaLibrary accept="image" onPick={items => { const item = items[0]; if (item) editor.chain().focus().setImage({ src: item.secureUrl, alt: item.altText || item.title || "", "data-media-id": item._id, "data-public-id": item.publicId } as Parameters<typeof editor.commands.setImage>[0]).run(); setMedia(false); }} /></Modal>
    <Modal open={!!mode} onClose={() => setMode(null)} title={mode === "youtube" ? "Embed YouTube video" : "Insert link"}><Input aria-label="URL" type="url" value={url} onChange={event => setUrl(event.target.value)} placeholder="https://" /><Button className="mt-4" disabled={!/^https?:\/\//i.test(url)} onClick={() => { if (mode === "youtube") { try { if (!["youtube.com", "www.youtube.com", "youtu.be", "www.youtube-nocookie.com"].includes(new URL(url).hostname)) return; } catch { return; } editor.commands.setYoutubeVideo({ src: url }); } else editor.chain().focus().extendMarkRange("link").setLink({ href: url }).run(); setMode(null); }}>Insert</Button></Modal>
  </div>;
}
