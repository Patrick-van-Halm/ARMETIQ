import { type ReactNode, useEffect, useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CopyConversationText } from "./transcript-message";

async function renderDiagram(source: string) {
  const { render } = await import("mermaid");
  const { svg, width, diagramType } = await render("diagram", source, {
    config: { theme: "dark" },
  });
  // Keep untrusted diagram markup out of the webview DOM.
  return {
    src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
    width,
    alt: `Mermaid ${diagramType} diagram`,
  };
}

function Diagram({ source }: { source: string }) {
  const [image, setImage] = useState<Awaited<
    ReturnType<typeof renderDiagram>
  > | null>();

  useEffect(() => {
    let active = true;
    // Wait for a pause in streamed Markdown before laying out a diagram.
    const timer = setTimeout(() => {
      void renderDiagram(source).then(
        (result) => active && setImage(result),
        () => active && setImage(null),
      );
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [source]);

  if (!image) {
    return (
      <p role="status" className="py-2 text-center text-muted-foreground">
        {image === null
          ? "Could not render this diagram. Select Code to view the source."
          : "Rendering diagram…"}
      </p>
    );
  }
  return (
    <img
      src={image.src}
      alt={image.alt}
      width={image.width}
      className="mx-auto max-w-none"
      onError={() => setImage(null)}
    />
  );
}

export function MermaidBlock({
  source,
  children,
}: {
  source: string;
  children: ReactNode;
}) {
  return (
    <Tabs defaultValue="diagram" className="my-2 min-w-0">
      <div className="flex items-center justify-between gap-2">
        <TabsList aria-label="Mermaid view">
          <TabsTrigger value="diagram">Diagram</TabsTrigger>
          <TabsTrigger value="code">Code</TabsTrigger>
        </TabsList>
        <CopyConversationText text={() => source} label="Copy code" iconOnly />
      </div>
      <TabsContent
        value="diagram"
        className="overflow-x-auto rounded-md bg-muted/60 p-3"
      >
        <Diagram key={source} source={source} />
      </TabsContent>
      <TabsContent value="code">{children}</TabsContent>
    </Tabs>
  );
}
