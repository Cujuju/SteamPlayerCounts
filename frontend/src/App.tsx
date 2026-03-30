/**
 * App.tsx — Root application component.
 *
 * Sets up SolidJS Router with the Dashboard as the main route.
 * Provides a minimal shell: the dashboard fills the full viewport.
 */
import { type Component } from 'solid-js';
import { Router, Route } from '@solidjs/router';
import { Dashboard } from './components/Dashboard';

export const App: Component = () => {
  return (
    <Router>
      <Route path="/" component={Dashboard} />
      {/* Future routes (e.g. /settings) can be added here */}
    </Router>
  );
};
