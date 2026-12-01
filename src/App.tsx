import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { MissingState } from './components/MissingState';
import { LibraryProvider } from './context/LibraryContext';
import { EditorPage } from './pages/EditorPage';
import { LibraryPage } from './pages/LibraryPage';
import { PlayPage } from './pages/PlayPage';

export function App() {
  return (
    <LibraryProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<LibraryPage />} />
          <Route path="/edit/:id?" element={<EditorPage />} />
          <Route path="/play/:id" element={<PlayPage />} />
          <Route
            path="*"
            element={
              <MissingState
                title="That page is not in Chordify"
                body="The library, editor, and stage view are the only screens in this app."
              />
            }
          />
        </Routes>
      </BrowserRouter>
    </LibraryProvider>
  );
}
