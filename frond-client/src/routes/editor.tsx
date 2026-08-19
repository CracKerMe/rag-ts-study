import { createFileRoute } from '@tanstack/react-router';
import { EditorApp } from '../client/react/EditorApp.js';

export const Route = createFileRoute('/editor')({ component: EditorApp });
