import { download, projectPath, upload } from '@/lib/stream';

type Props = { params: Promise<{ id: string }> };

export async function GET(request: Request, props: Props) {
  const name = new URL(request.url).searchParams.get('path')?.split('/').at(-1) || 'file';
  return download(projectPath((await props.params).id, '/files/content', request, ['service', 'volume', 'path']), name);
}

export async function PUT(request: Request, props: Props) {
  return upload(projectPath((await props.params).id, '/files/content', request, ['service', 'volume', 'path', 'name']), request);
}
