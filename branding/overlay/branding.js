/* SPDX-License-Identifier: Apache-2.0 */
/*
 * Product branding for the editor UI.
 * Values are substituted from brand.config.json by scripts/render-brand.sh.
 *
 * This file replaces the upstream branding.js. Keep it defensive: the editor may
 * call it before the document header exists, and the same script is used by the
 * desktop and mobile layouts.
 */

var brandProductName = '__BRAND__';
var brandProductURL = 'https://__DOMAIN__';
var brandProductFAQURL = '__SUPPORT_URL__';
var menuItems;

(function () {
	'use strict';

	function whenReady(selector, callback, attempt) {
		attempt = attempt || 0;
		var element = document.querySelector(selector);
		if (element) {
			callback(element);
			return;
		}
		if (attempt < 40) {
			window.setTimeout(function () {
				whenReady(selector, callback, attempt + 1);
			}, 250);
		}
	}

	function applyHeader() {
		whenReady('#document-header > a', function (logo) {
			logo.setAttribute('data-cooltip', brandProductName);
			logo.setAttribute('href', brandProductURL);
			logo.setAttribute('rel', 'noopener noreferrer');
			logo.addEventListener('click', function (event) {
				event.preventDefault();
				window.open(brandProductURL, '_blank', 'noopener,noreferrer');
			});
			menuItems = document.querySelectorAll('#main-menu > li > a');
		});
	}

	function applyAbout() {
		whenReady('#about-dialog-info', function (dialog) {
			var existing = document.getElementById('brand-about-line');
			if (existing) {
				return;
			}
			var line = document.createElement('div');
			line.id = 'brand-about-line';
			line.style.marginInlineEnd = 'auto';
			line.style.textAlign = 'center';
			line.style.fontSize = '0.9em';
			line.appendChild(document.createTextNode(brandProductName + ' \u2014 built on the LibreOffice engine.'));
			dialog.appendChild(line);
		});
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', function () {
			applyHeader();
			applyAbout();
		});
	} else {
		applyHeader();
		applyAbout();
	}
})();
