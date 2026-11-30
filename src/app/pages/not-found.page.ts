/**
 * NotFoundComponent (404 Page)
 *
 * Displays a 404 page for invalid routes, and keeps it out of search (RF6 6.3). The
 * status is still 200: Firebase Hosting answers every address the app draws with the
 * app shell (docs/features/seo.html).
 */

import { RouteMeta } from '@analogjs/router';
import { Component, inject } from '@angular/core';
import { Meta } from '@angular/platform-browser';
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { keepOutOfSearch } from '../core/site/search-engines';

export const routeMeta: RouteMeta = {
    title: 'Page Not Found',
    data: { titleKey: 'member.titles.not_found' },
};

@Component({
    selector: 'arc-not-found',
    standalone: true,
    imports: [RouterLink, TranslocoPipe],
    template: `
    <div class="not-found-container">
      <div class="not-found-content">
        <h1 class="error-code">404</h1>
        <p class="error-message"><span class="text-danger">{{ 'member.not_found.oops' | transloco }}</span> {{ 'member.not_found.heading' | transloco }}</p>
        <p class="error-description">{{ 'member.not_found.description' | transloco }}</p>
        <a routerLink="/" class="btn-home">{{ 'member.not_found.home' | transloco }}</a>
      </div>
    </div>
  `,
    styles: [`
    .not-found-container {
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      background: linear-gradient(135deg, light-dark(#f5f7fa, #24272a) 0%, #c3cfe2 100%);
    }
    
    .not-found-content {
      text-align: center;
      padding: 40px;
      background: light-dark(white, #1e2124);
      border-radius: 16px;
      box-shadow: 0 10px 40px rgba(0, 0, 0, 0.1);
      max-width: 400px;
    }
    
    .error-code {
      font-size: 120px;
      font-weight: 700;
      color: light-dark(#1a1a2e, #c6cace);
      margin: 0;
      line-height: 1;
    }
    
    .error-message {
      font-size: 24px;
      margin: 10px 0;
      color: light-dark(#333, #b9bec3);
    }
    
    .text-danger {
      color: #dc3545;
    }
    
    .error-description {
      color: light-dark(#666, #8f979f);
      margin-bottom: 30px;
    }
    
    .btn-home {
      display: inline-block;
      padding: 12px 30px;
      background: linear-gradient(135deg, #3c76f5, #1d47a3);
      color: white;
      text-decoration: none;
      border-radius: 8px;
      font-weight: 600;
      transition: transform 0.2s, box-shadow 0.2s;
    }
    
    .btn-home:hover {
      transform: translateY(-2px);
      box-shadow: 0 6px 20px rgba(29, 71, 163, 0.4);
    }
  `]
})
export default class NotFoundComponent {
    constructor() {
        keepOutOfSearch(inject(Meta));
    }
}
