import { download, projectPath, upload } from '@/lib/stream';

type Props = { params: Promise<{ id: string; databaseId: string }> };

const address = async ({ params }: Props) => {
  const { id, databaseId } = await params;
  return projectPath(id, `/databases/${encodeURIComponent(databaseId)}/content`);
};

export async function GET(_request: Request, props: Props) {
  return download(await address(props));
}

export async function PUT(request: Request, props: Props) {
  return upload(await address(props), request);
}
