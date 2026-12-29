import { isRequestAuthenticated } from "@/lib/auth";
import { getBookById } from "@/lib/db";
import { BookReaderRouter } from "@/components/reader/BookReaderRouter";
import { BookFormat } from "@/lib/types";

export const dynamic = "force-dynamic";

export default async function ReadBookPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  let initialFormat: BookFormat | null = null;

  const authed = await isRequestAuthenticated();
  if (authed) {
    const book = getBookById(id);
    if (book) {
      initialFormat =
        book.format === "pdf" || book.file_path.toLowerCase().endsWith(".pdf")
          ? "pdf"
          : "epub";
    } else {
      initialFormat = "epub";
    }
  }

  return <BookReaderRouter bookId={id} initialFormat={initialFormat} />;
}
