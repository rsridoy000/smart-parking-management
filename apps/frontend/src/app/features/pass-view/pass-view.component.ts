import { Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { ActivatedRoute } from '@angular/router';
import { environment } from '../../../environments/environment';
import { SMART_PARKING_LOGO } from '../../shared/constants/logo.constant';
import { paymentMethodLabel } from '../../shared/models/registration.model';
import { jsPDF } from 'jspdf';
import {
  exportTicketElementAsPdf,
  printTicketElement,
} from '../../shared/utils/invoice-pdf.util';

@Component({
  selector: 'app-pass-view',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './pass-view.component.html',
  styleUrl: './pass-view.component.scss'
})
export class PassViewComponent implements OnInit {
  readonly paymentMethodLabel = paymentMethodLabel;
  passData: any = null;
  error = false;
  loading = true;
  readonly brandLogo = SMART_PARKING_LOGO;

  private http = inject(HttpClient);

  constructor(private route: ActivatedRoute) { }

  ngOnInit(): void {
    this.route.queryParams.subscribe(params => {
      const token = params['t'] || params['token'];
      if (!token) {
        // Old base64-data QRs are no longer trusted; a real pass must verify by token.
        this.loading = false;
        this.error = true;
        return;
      }
      this.loading = true;
      this.error = false;
      // Pass data comes only from backend token verification, never from URL parameters.
      this.http
        .get<{ pass: any }>(`${this.apiBase()}/api/public/pass/${encodeURIComponent(token)}`)
        .subscribe({
          next: (res) => {
            this.loading = false;
            if (!res?.pass) {
              this.error = true;
              return;
            }
            this.passData = res.pass;
            if (params['auto']) {
              setTimeout(() => {
                this.downloadPdf();
              }, 400);
            }
          },
          error: () => {
            this.loading = false;
            this.error = true;
          },
        });
    });
  }

  private apiBase(): string {
    // When accessed from a phone (LAN IP or HTTPS tunnel), use same-origin /api via Angular dev proxy
    // so backend verification works without :3001 port exposure or Mixed Content issues.
    if (
      environment.apiUrl.includes('localhost') &&
      typeof window !== 'undefined' &&
      window.location.hostname !== 'localhost' &&
      window.location.hostname !== '127.0.0.1'
    ) {
      return '';
    }
    return environment.apiUrl;
  }

  printPass(): void {
    printTicketElement('pass-ticket-card', 'pass-print-iframe', 'Parking Pass Invoice');
  }

  async downloadPdf(): Promise<void> {
    if (!this.passData) return;
    const r = this.passData;
    const exported = await exportTicketElementAsPdf(
      'pass-ticket-card',
      `Parking_Pass_${r.slot}_${r.token}.pdf`,
    );
    if (exported) return;

    const doc = new jsPDF();

    doc.addImage(SMART_PARKING_LOGO, 'PNG', 84, 7, 42, 15);

    doc.setFontSize(10);
    doc.setTextColor(100, 116, 139);
    doc.text('Official Parking Pass & Token Invoice', 105, 26.5, { align: 'center' });
    doc.setDrawColor(226, 232, 240);
    doc.line(15, 30, 195, 30);

    doc.setFillColor(240, 253, 250);
    doc.roundedRect(15, 35, 180, 24, 3, 3, 'F');
    doc.setFontSize(14);
    doc.setTextColor(15, 23, 42);
    doc.text(`SERIAL NO: #${r.listSl ?? r.serial}`, 20, 46);
    doc.setTextColor(8, 145, 178);
    doc.setFontSize(15);
    doc.text(`TOKEN: ${r.token}`, 85, 46);
    doc.setTextColor(15, 23, 42);
    doc.setFontSize(13);
    doc.text(`SLOT: ${r.slot}`, 155, 46);
    doc.setFontSize(9);
    doc.setTextColor(100, 116, 139);
    doc.text(`Issued Date & Time: ${r.date}`, 20, 54);
    doc.text(`Operator: ${r.approvedBy || 'Smart Parking System'}`, 130, 54);

    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(15, 65, 87, 44, 2, 2, 'FD');
    doc.setFontSize(10);
    doc.setTextColor(8, 145, 178);
    doc.text('CUSTOMER DETAILS', 20, 73);
    doc.setTextColor(15, 23, 42);
    doc.setFontSize(9);
    doc.text(`Name: ${r.name}`, 20, 83);
    doc.text(`Mobile: ${r.mobile}`, 20, 93);
    doc.text(`Account: Registered Member`, 20, 101);

    doc.setFillColor(248, 250, 252);
    doc.roundedRect(108, 65, 87, 44, 2, 2, 'FD');
    doc.setFontSize(10);
    doc.setTextColor(8, 145, 178);
    doc.text('VEHICLE DETAILS', 113, 73);
    doc.setTextColor(15, 23, 42);
    doc.setFontSize(9);
    doc.text(`Plate: ${r.vehicle}`, 113, 83);
    doc.text(`Type: ${r.type}`, 113, 93);
    const modelStr = (r.model && r.model.trim()) ? r.model.trim() : 'None';
    doc.text(`Model: ${modelStr}`, 113, 101);

    doc.setFillColor(248, 250, 252);
    doc.roundedRect(15, 115, 87, 48, 2, 2, 'FD');
    doc.setFontSize(10);
    doc.setTextColor(8, 145, 178);
    doc.text('PARKING & PACKAGE', 20, 123);
    doc.setTextColor(15, 23, 42);
    doc.setFontSize(9);
    doc.text(`Package: ${r.pkg} Pass`, 20, 133);
    doc.text(`Assigned Slot: ${r.slot}`, 20, 141);
    if (r.pkg === 'Monthly' && r.validity) {
      doc.setTextColor(8, 145, 178);
      doc.text(`Valid Till: ${r.validity}`, 20, 149);
      doc.setTextColor(15, 23, 42);
    } else {
      doc.text(`Validity: ${r.validity || 'One Day Pass'}`, 20, 149);
    }

    doc.setFillColor(248, 250, 252);
    doc.roundedRect(108, 115, 87, 48, 2, 2, 'FD');
    doc.setFontSize(10);
    doc.setTextColor(8, 145, 178);
    doc.text('PAYMENT DETAILS', 113, 123);
    doc.setTextColor(15, 23, 42);
    doc.setFontSize(9);
    doc.text(`Total Amount: BDT ${r.amount}`, 113, 133);
    doc.text(`Method: ${paymentMethodLabel(r.payment)}`, 113, 141);
    doc.setTextColor(5, 150, 105);
    doc.text(`Payment Status: PAID`, 113, 153);

    doc.setDrawColor(226, 232, 240);
    doc.line(15, 172, 195, 172);
    doc.setFontSize(9);
    doc.setTextColor(100, 116, 139);
    doc.text('Present this token number at Gate Entry / Exit.', 105, 180, { align: 'center' });
    doc.text('Thank you for choosing Smart Parking Management!', 105, 186, { align: 'center' });

    doc.save(`Parking_Pass_${r.slot}_${r.token}.pdf`);
  }
}
