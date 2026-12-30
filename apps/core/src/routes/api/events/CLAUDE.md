# Dashboard events

`+server.ts` serves one authenticated event stream per dashboard window. GET registers the stream and POST replaces its watched chats. Keep all cleanup tied to the stream. Legacy event routes remain available separately.
