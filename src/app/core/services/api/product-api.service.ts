import { Injectable } from '@angular/core';
import { Observable, map, catchError, of } from 'rxjs';
import { BaseApiService } from './base-api.service';
import { API_ENDPOINTS } from '../../constants/api-endpoints';
import { ApiResponse, extractData } from '../../models/api-response.model';
import { ProductDto, CreateProductDto, UpdateProductDto } from '../../models/catering.model';

export type { ProductDto, CreateProductDto, UpdateProductDto };

/**
 * 3️⃣ Product API Service (Layer 3: [3. API Service])
 * Responsible for pure HTTP requests with the backend API via BaseApiService.
 */
@Injectable({
  providedIn: 'root'
})
export class ProductApiService extends BaseApiService {
  /** Get list of products (GET /api/Products) */
  /** One product as the server has it now (GET /api/Products/{id}) — used to read the live stock before a sale. */
  getProduct(id: string): Observable<ProductDto> {
    return this.get<ApiResponse<ProductDto>>(API_ENDPOINTS.PRODUCTS.BY_ID(id)).pipe(map(extractData));
  }

  getProducts(): Observable<ProductDto[]> {
    return this.get<ApiResponse<ProductDto[] | { items: ProductDto[] }> | ProductDto[]>(
      API_ENDPOINTS.PRODUCTS.LIST
    ).pipe(
      map(res => {
        if (!res) return [];
        if (Array.isArray(res)) return res;
        if (Array.isArray(res.data)) {
          return res.data;
        }
        return (res.data as { items: ProductDto[] })?.items ?? [];
      })
    );
  }

  /** Create product via JSON or FormData (POST /api/Products) */
  createProduct(payload: CreateProductDto | FormData): Observable<ProductDto> {
    let body: FormData | Record<string, any> = payload;
    if (!(payload instanceof FormData)) {
      const formData = new FormData();
      const nameVal = (payload as any).name || (payload as any).Name || '';
      formData.append('Name', nameVal);
      formData.append('name', nameVal);
      formData.append('PiecePrice', String((payload as any).piecePrice ?? (payload as any).PiecePrice ?? 0));
      formData.append('piecePrice', String((payload as any).piecePrice ?? (payload as any).PiecePrice ?? 0));
      formData.append('Cost', String((payload as any).cost ?? (payload as any).Cost ?? 0));
      formData.append('cost', String((payload as any).cost ?? (payload as any).Cost ?? 0));
      formData.append('Quantity', String((payload as any).quantity ?? (payload as any).Quantity ?? 0));
      formData.append('quantity', String((payload as any).quantity ?? (payload as any).Quantity ?? 0));

      const serial = (payload as any).serialNo || (payload as any).SerialNo;
      if (serial) {
        formData.append('SerialNo', String(serial));
        formData.append('serialNo', String(serial));
      }

      const img = (payload as any).imageUrl || (payload as any).ImageUrl;
      if (img) {
        formData.append('ImageUrl', String(img));
        formData.append('imageUrl', String(img));
      }

      const exp = (payload as any).expireDate || (payload as any).ExpireDate;
      if (exp) {
        formData.append('ExpireDate', String(exp));
        formData.append('expireDate', String(exp));
      }

      const cat = (payload as any).category || (payload as any).Category;
      if (cat) {
        formData.append('Category', String(cat));
        formData.append('category', String(cat));
      }

      body = formData;
    }
    return this.post<ApiResponse<ProductDto>>(API_ENDPOINTS.PRODUCTS.LIST, body).pipe(
      map(extractData)
    );
  }

  /** Update product (PUT /api/Products/{id}) */
  updateProduct(id: string, payload: UpdateProductDto | FormData): Observable<ProductDto> {
    let body: FormData | Record<string, any> = payload;
    if (!(payload instanceof FormData)) {
      const formData = new FormData();
      const nameVal = (payload).name || (payload).Name || '';
      formData.append('Name', nameVal);
      formData.append('name', nameVal);
      formData.append('PiecePrice', String((payload).piecePrice ?? (payload).PiecePrice ?? 0));
      formData.append('piecePrice', String((payload).piecePrice ?? (payload).PiecePrice ?? 0));
      formData.append('Cost', String((payload).cost ?? (payload).Cost ?? 0));
      formData.append('cost', String((payload).cost ?? (payload).Cost ?? 0));
      formData.append('Quantity', String((payload).quantity ?? (payload).Quantity ?? 0));
      formData.append('quantity', String((payload).quantity ?? (payload).Quantity ?? 0));

      const serial = (payload).serialNo || (payload).SerialNo;
      if (serial) {
        formData.append('SerialNo', String(serial));
        formData.append('serialNo', String(serial));
      }

      const img = (payload).imageUrl || (payload as any).ImageUrl;
      if (img) {
        formData.append('ImageUrl', String(img));
        formData.append('imageUrl', String(img));
      }

      const exp = (payload as any).expireDate || (payload as any).ExpireDate;
      if (exp) {
        formData.append('ExpireDate', String(exp));
        formData.append('expireDate', String(exp));
      }

      const cat = (payload as any).category || (payload as any).Category;
      if (cat) {
        formData.append('Category', String(cat));
        formData.append('category', String(cat));
      }

      if ((payload as any).removeImage) {
        formData.append('removeImage', 'true');
        formData.append('RemoveImage', 'true');
      }

      body = formData;
    }
    return this.put<ApiResponse<ProductDto>>(API_ENDPOINTS.PRODUCTS.BY_ID(id), body).pipe(
      map(extractData)
    );
  }

  /** Delete product (DELETE /api/Products/{id}) */
  deleteProduct(id: string): Observable<boolean> {
    return this.delete<ApiResponse<boolean>>(API_ENDPOINTS.PRODUCTS.BY_ID(id)).pipe(
      map(extractData)
    );
  }

  /** Upload product image (POST /api/Products/{id}/image) */
  uploadProductImage(id: string, file: File): Observable<any> {
    const formData = new FormData();
    formData.append('imageFile', file, file.name);
    formData.append('file', file, file.name);
    formData.append('image', file, file.name);
    formData.append('Image', file, file.name);
    return this.post<any>(API_ENDPOINTS.PRODUCTS.IMAGE(id), formData).pipe(
      map(res => {
        if (!res) return null;
        if (typeof res === 'string') return res;
        if (res.data) return res.data;
        return res;
      })
    );
  }

  /** Delete product image (Admin) — DELETE /api/Products/{id}/image */
  deleteProductImage(id: string): Observable<boolean> {
    return this.delete<ApiResponse<boolean>>(API_ENDPOINTS.PRODUCTS.IMAGE(id)).pipe(
      map(res => {
        if (!res) return true;
        return res.data !== undefined ? !!res.data : (res.success ?? res.isSuccess ?? true);
      }),
      catchError((err: any) => {
        console.warn('[ProductApiService] deleteProductImage error:', err);
        return of(false);
      })
    );
  }

  /**
   * Change the stock only, by a signed amount (restock = positive, count / damage = negative) —
   * POST /api/Products/{id}/adjust-stock. The server refuses to go below zero with a clear message.
   */
  adjustStock(id: string, change: number, reason: string): Observable<ProductDto> {
    return this.post<ApiResponse<ProductDto>>(API_ENDPOINTS.PRODUCTS.ADJUST_STOCK(id), { change, reason }).pipe(map(extractData));
  }

  /** Get unique product categories list — GET /api/Products/categories */
  getProductCategories(): Observable<string[]> {
    return this.get<ApiResponse<string[]> | string[]>(API_ENDPOINTS.PRODUCTS.CATEGORIES).pipe(
      map(res => {
        if (Array.isArray(res)) return res;
        if (res && Array.isArray((res as any).data)) return (res as any).data;
        return [];
      }),
      catchError(() => of([]))
    );
  }
}
