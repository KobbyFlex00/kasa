import { Suspense } from "react";
import { MeetingClient } from "./meeting-client";

async function Meeting({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <MeetingClient key={id} id={id} />;
}

export default function MeetingPage(props: PageProps<"/meetings/[id]">) {
  return (
    <Suspense fallback={<p className="text-gray-500">Loading…</p>}>
      <Meeting params={props.params} />
    </Suspense>
  );
}
